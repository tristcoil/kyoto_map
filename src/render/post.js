// Render pipeline. The scene is drawn once per frame into a 4x multisampled HDR target that keeps its depth;
// everything after works from those two images, so nothing draws the city a second time:
//   ambient occlusion  half resolution, from the depth alone (normals rebuilt from depth), depth-aware blur
//   bloom              while the lights are on (dusk, night): the bright parts blurred down a small mip chain
//   output             AO and bloom applied, tone mapping, sRGB, vignette and dither, in one pass
//   tilt-shift         optional miniature lens, on the finished image
// Every pass is timed on the GPU where the browser allows it (dynamic resolution, ?prof=1).

import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { GpuTimer } from './gputimer.js';

const VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const AO_FRAG = /* glsl */ `
uniform highp sampler2D tDepth;
uniform vec2 uFull;          // depth texture size
uniform mat4 uProjInv;
uniform float uRadiusPx;     // sampling radius in half-res pixels
uniform float uPxWorld;      // metres per half-res pixel, 1 m from the camera
uniform float uMinR, uMaxR;  // radius limits in metres
uniform float uIntensity, uBias;
varying vec2 vUv;

vec3 viewPos(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  vec4 p = uProjInv * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}

void main() {
  vec2 uv = (floor(gl_FragCoord.xy) * 2.0 + 0.5) / uFull; // top-left full-res pixel of this 2x2 block
  if (texture2D(tDepth, uv).x >= 1.0) { gl_FragColor = vec4(1.0, 1e5, 0.0, 1.0); return; }
  vec3 P = viewPos(uv);
  // face normal from the depth: per axis, the neighbour on the same surface (the smaller step)
  vec2 dx = vec2(2.0 / uFull.x, 0.0), dy = vec2(0.0, 2.0 / uFull.y);
  vec3 pr = viewPos(uv + dx), pl = viewPos(uv - dx), pu = viewPos(uv + dy), pd = viewPos(uv - dy);
  vec3 ex = abs(pr.z - P.z) < abs(P.z - pl.z) ? pr - P : P - pl;
  vec3 ey = abs(pu.z - P.z) < abs(P.z - pd.z) ? pu - P : P - pd;
  vec3 N = normalize(cross(ex, ey));
  float dist = -P.z;
  float R = clamp(uRadiusPx * uPxWorld * dist, uMinR, uMaxR);
  float rPx = R / (uPxWorld * dist);
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float occ = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    float a = (float(i) + noise) / float(SAMPLES);
    float ang = float(i) * 2.3999632 + noise * 6.2831853;
    vec2 o = vec2(cos(ang), sin(ang)) * max(a * rPx, 1.0);
    vec3 v = viewPos(uv + o * 2.0 / uFull) - P;
    float vv = dot(v, v);
    float fall = max(0.0, 1.0 - vv / (R * R));
    occ += max(dot(v, N) * inversesqrt(vv + 1e-6) - uBias, 0.0) * fall;
  }
  float ao = clamp(1.0 - uIntensity * occ / float(SAMPLES), 0.0, 1.0);
  gl_FragColor = vec4(ao, dist, 0.0, 1.0);
}`;

// separable, depth-aware blur of the AO (r) keeping the distance (g)
const BLUR_FRAG = /* glsl */ `
uniform sampler2D tAO;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec2 c = texture2D(tAO, vUv).rg;
  float tol = c.g * 0.02 + 0.4;
  float s = c.r, w = 1.0;
  for (int i = 1; i <= 4; i++) {
    float g = exp(-float(i * i) / 9.0);
    vec2 a = texture2D(tAO, vUv + uStep * float(i)).rg;
    vec2 b = texture2D(tAO, vUv - uStep * float(i)).rg;
    float wa = g * max(0.0, 1.0 - abs(a.g - c.g) / tol);
    float wb = g * max(0.0, 1.0 - abs(b.g - c.g) / tol);
    s += a.r * wa + b.r * wb;
    w += wa + wb;
  }
  gl_FragColor = vec4(s / w, c.g, 0.0, 1.0);
}`;

// bloom: dual-filter down (with a soft threshold on the first step) and up (adding each level back)
const DOWN_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold, uPrefilter;
varying vec2 vUv;
void main() {
  vec3 s = texture2D(tSrc, vUv).rgb * 4.0;
  s += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  s *= 0.125;
  if (uPrefilter > 0.5) {
    float br = max(s.r, max(s.g, s.b));
    float soft = clamp(br - uThreshold + 0.4, 0.0, 0.8);
    soft = soft * soft / 1.6;
    s *= max(soft, br - uThreshold) / max(br, 1e-4);
    s = min(s, vec3(24.0));
  }
  gl_FragColor = vec4(s, 1.0);
}`;
const UP_FRAG = /* glsl */ `
uniform sampler2D tLow, tCur;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec2 h = uTexel;
  vec3 s = texture2D(tLow, vUv + vec2(-2.0 * h.x, 0.0)).rgb + texture2D(tLow, vUv + vec2(2.0 * h.x, 0.0)).rgb
         + texture2D(tLow, vUv + vec2(0.0, -2.0 * h.y)).rgb + texture2D(tLow, vUv + vec2(0.0, 2.0 * h.y)).rgb;
  s += 2.0 * (texture2D(tLow, vUv + vec2(-h.x, h.y)).rgb + texture2D(tLow, vUv + vec2(h.x, h.y)).rgb
            + texture2D(tLow, vUv + vec2(h.x, -h.y)).rgb + texture2D(tLow, vUv + vec2(-h.x, -h.y)).rgb);
  gl_FragColor = vec4(s / 12.0 + texture2D(tCur, vUv).rgb, 1.0);
}`;

const OUT_FRAG = /* glsl */ `
uniform sampler2D tColor, tAO, tBloom;
uniform highp sampler2D tDepth;
uniform vec2 uAORes;
uniform float uAO, uBloom, uVignette, uNear, uFar;
#include <tonemapping_pars_fragment>
varying vec2 vUv;

// half-res AO back to full res: bilinear, weighted toward samples at this pixel's distance
float aoAt(vec2 uv, float z) {
  vec2 p = uv * uAORes - 0.5;
  vec2 i = floor(p), f = p - i, t = 1.0 / uAORes;
  vec2 b = (i + 0.5) * t;
  vec2 a00 = texture2D(tAO, b).rg, a10 = texture2D(tAO, b + vec2(t.x, 0.0)).rg;
  vec2 a01 = texture2D(tAO, b + vec2(0.0, t.y)).rg, a11 = texture2D(tAO, b + t).rg;
  vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
  vec4 dz = abs(vec4(a00.g, a10.g, a01.g, a11.g) - z) / (z * 0.015 + 0.3);
  w = w / (1.0 + dz * dz * 4.0) + 1e-5;
  return dot(vec4(a00.r, a10.r, a01.r, a11.r), w) / (w.x + w.y + w.z + w.w);
}

void main() {
  vec3 c = texture2D(tColor, vUv).rgb;
  if (uAO > 0.0) {
    float d = texture2D(tDepth, vUv).x;
    if (d < 1.0) {
      float z = (uNear * uFar) / (uFar - (uFar - uNear) * d);
      c *= mix(1.0, aoAt(vUv, z), uAO);
    }
  }
  if (uBloom > 0.0) c += texture2D(tBloom, vUv).rgb * uBloom;
  c = NeutralToneMapping(c);
  vec4 o = sRGBTransferOETF(vec4(c, 1.0));
  vec2 p = vUv - 0.5;
  o.rgb *= 1.0 - uVignette * smoothstep(0.25, 0.85, length(p * vec2(1.0, 0.85)));
  o.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(o.rgb, 1.0);
}`;

const TILT_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uDir, uRes;
uniform float uFocus, uBand, uAmount;
varying vec2 vUv;
void main() {
  float d = max(0.0, abs(vUv.y - uFocus) - uBand);
  float r = clamp(d * 3.2, 0.0, 1.0) * uAmount;
  vec4 c = vec4(0.0);
  float wsum = 0.0;
  for (int i = -6; i <= 6; i++) {
    float t = float(i) / 6.0;
    float w = exp(-t * t * 2.0);
    c += texture2D(tSrc, vUv + uDir * t * r / uRes) * w;
    wsum += w;
  }
  gl_FragColor = c / wsum;
}`;

const mat = (fragmentShader, uniforms, defines = {}) => new THREE.ShaderMaterial({
  vertexShader: VERT, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false, toneMapped: false,
});
const V2 = () => new THREE.Vector2();
const BLOOM_LEVELS = 5;

export class Post {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.timer = new GpuTimer(renderer.getContext());
    this.w = 1; this.h = 1;
    this.aoOn = true;
    this.aoStrength = 1;
    this.bloom = 0; // set from the light: 0 by day, up to 1 at night
    this.tilt = false;
    this.inScene = false;

    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.sceneRT.depthTexture = new THREE.DepthTexture(1, 1);
    const half = { type: THREE.HalfFloatType, format: THREE.RGFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
    this.aoA = new THREE.WebGLRenderTarget(1, 1, half);
    this.aoB = new THREE.WebGLRenderTarget(1, 1, half);
    const hdr = { type: THREE.HalfFloatType, depthBuffer: false };
    this.down = Array.from({ length: BLOOM_LEVELS }, () => new THREE.WebGLRenderTarget(1, 1, hdr));
    this.up = Array.from({ length: BLOOM_LEVELS - 1 }, () => new THREE.WebGLRenderTarget(1, 1, hdr));
    this.ldrA = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
    this.ldrB = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });

    this.aoMat = mat(AO_FRAG, {
      tDepth: { value: null }, uFull: { value: V2() }, uProjInv: { value: new THREE.Matrix4() },
      uRadiusPx: { value: 34 }, uPxWorld: { value: 1 }, uMinR: { value: 1.2 }, uMaxR: { value: 260 },
      uIntensity: { value: 1.5 }, uBias: { value: 0.1 },
    }, { SAMPLES: 12 });
    this.blurMat = mat(BLUR_FRAG, { tAO: { value: null }, uStep: { value: V2() } });
    this.downMat = mat(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: V2() }, uThreshold: { value: 1.0 }, uPrefilter: { value: 0 } });
    this.upMat = mat(UP_FRAG, { tLow: { value: null }, tCur: { value: null }, uTexel: { value: V2() } });
    this.outMat = mat(OUT_FRAG, {
      tColor: { value: null }, tDepth: { value: null }, tAO: { value: null }, tBloom: { value: null },
      uAORes: { value: V2() }, uAO: { value: 1 }, uBloom: { value: 0 }, uVignette: { value: 0.22 },
      uNear: { value: 1 }, uFar: { value: 2 }, toneMappingExposure: { value: 1 },
    });
    this.tiltMat = mat(TILT_FRAG, {
      tSrc: { value: null }, uDir: { value: new THREE.Vector2(1, 0) }, uRes: { value: V2() },
      uFocus: { value: 0.52 }, uBand: { value: 0.16 }, uAmount: { value: 7.0 },
    });
    this.quad = new FullScreenQuad(this.aoMat);

    // the shadow map, when it is redrawn, comes first inside renderer.render: time it apart from the scene
    const sm = renderer.shadowMap, drawShadows = sm.render.bind(sm);
    sm.render = (...a) => { drawShadows(...a); if (this.inScene) this.timer.mark('scene'); };
  }

  setTilt(on) { this.tilt = on; }
  setAO(on) { this.aoOn = on; }
  setSamples(n) { if (this.sceneRT.samples !== n) { this.sceneRT.samples = n; this.sceneRT.dispose(); } }

  // w, h: drawing-buffer pixels
  setSize(w, h) {
    this.w = w; this.h = h;
    this.sceneRT.setSize(w, h);
    const hw = Math.max(1, Math.ceil(w / 2)), hh = Math.max(1, Math.ceil(h / 2));
    this.aoA.setSize(hw, hh);
    this.aoB.setSize(hw, hh);
    let bw = hw, bh = hh;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      this.down[i].setSize(bw, bh);
      if (i < BLOOM_LEVELS - 1) this.up[i].setSize(bw, bh);
      bw = Math.max(1, Math.ceil(bw / 2)); bh = Math.max(1, Math.ceil(bh / 2));
    }
    this.ldrA.setSize(w, h);
    this.ldrB.setSize(w, h);
    this.tiltMat.uniforms.uRes.value.set(w, h);
  }

  pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  draw() {
    const r = this.renderer, t = this.timer, cam = this.camera;
    t.begin();
    t.mark('shadow');
    this.inScene = true;
    r.setRenderTarget(this.sceneRT);
    r.render(this.scene, cam);
    this.inScene = false;

    const ao = this.aoOn ? this.aoStrength : 0;
    if (ao > 0.02) {
      t.mark('ao');
      const u = this.aoMat.uniforms;
      u.tDepth.value = this.sceneRT.depthTexture;
      u.uFull.value.set(this.w, this.h);
      u.uProjInv.value.copy(cam.projectionMatrixInverse);
      u.uPxWorld.value = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / this.aoA.height;
      this.pass(this.aoMat, this.aoA);
      const b = this.blurMat.uniforms;
      b.tAO.value = this.aoA.texture; b.uStep.value.set(1 / this.aoA.width, 0);
      this.pass(this.blurMat, this.aoB);
      b.tAO.value = this.aoB.texture; b.uStep.value.set(0, 1 / this.aoA.height);
      this.pass(this.blurMat, this.aoA);
    }

    if (this.bloom > 0.02) {
      t.mark('bloom');
      const d = this.downMat.uniforms;
      let src = this.sceneRT.texture, sw = this.w, sh = this.h;
      for (let i = 0; i < BLOOM_LEVELS; i++) {
        d.tSrc.value = src; d.uTexel.value.set(1 / sw, 1 / sh); d.uPrefilter.value = i === 0 ? 1 : 0;
        this.pass(this.downMat, this.down[i]);
        src = this.down[i].texture; sw = this.down[i].width; sh = this.down[i].height;
      }
      const u = this.upMat.uniforms;
      let low = this.down[BLOOM_LEVELS - 1].texture;
      for (let i = BLOOM_LEVELS - 2; i >= 0; i--) {
        u.tLow.value = low; u.tCur.value = this.down[i].texture;
        u.uTexel.value.set(1 / this.down[i].width, 1 / this.down[i].height);
        this.pass(this.upMat, this.up[i]);
        low = this.up[i].texture;
      }
    }

    t.mark('output');
    const o = this.outMat.uniforms;
    o.tColor.value = this.sceneRT.texture;
    o.tDepth.value = this.sceneRT.depthTexture;
    o.tAO.value = this.aoA.texture;
    o.uAORes.value.set(this.aoA.width, this.aoA.height);
    o.uAO.value = ao > 0.02 ? ao : 0;
    o.tBloom.value = this.up[0].texture;
    o.uBloom.value = this.bloom > 0.02 ? this.bloom : 0;
    o.uNear.value = cam.near; o.uFar.value = cam.far;
    o.toneMappingExposure.value = r.toneMappingExposure;
    if (!this.tilt) this.pass(this.outMat, null);
    else {
      this.pass(this.outMat, this.ldrA);
      const tl = this.tiltMat.uniforms;
      tl.tSrc.value = this.ldrA.texture; tl.uDir.value.set(1, 0);
      this.pass(this.tiltMat, this.ldrB);
      tl.tSrc.value = this.ldrB.texture; tl.uDir.value.set(0, 1);
      this.pass(this.tiltMat, null);
    }
    t.end();
  }
}
