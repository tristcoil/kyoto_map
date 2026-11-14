// Uniforms shared by every material of the model (the objects are shared, so one update reaches all shaders).
//   uNight 0 = day … 1 = night: lit windows, glowing streets, temple light-ups, lit train windows
//   uTime  seconds, for the water shimmer
export const SHARED = { uNight: { value: 0 }, uTime: { value: 0 } };

// adds the shared uniforms to a shader in onBeforeCompile and declares them in both stages
export function useShared(shader) {
  shader.uniforms.uNight = SHARED.uNight;
  shader.uniforms.uTime = SHARED.uTime;
  const decl = 'uniform float uNight;\nuniform float uTime;\n';
  shader.vertexShader = decl + shader.vertexShader;
  shader.fragmentShader = decl + shader.fragmentShader;
}
