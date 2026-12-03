// The model reference: every equation of the coverage model with its variables, units, code location, primary
// source and a readable explanation, then the reference models the propagation lab judges it against.

import './lab.css';
import 'katex/dist/katex.min.css';
import katex from 'katex';
import { EQUATIONS, GROUPS, SRC, WIKI, linksHtml } from './equations.js';
import { esc } from './plot.js';
import { ICON } from '../ui/icons.js';

const K = (tex, display = true) => katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'html' });

// the lab's references: not part of the model, used to check it
export const REFERENCE_MODELS = [
  {
    id: 'pe', title: 'Parabolic equation (exact 2D reference)',
    tex: String.raw`u(x + \Delta x, z) = \mathcal{F}^{-1}\!\left\{ e^{\,i\Delta x\left(\sqrt{k^2 - p^2} - k\right)}\,\mathcal{F}\{u(x, z)\} \right\},\qquad A = -20\log_{10}\frac{|u|}{|u_{\text{free}}|}`,
    about: 'A full-wave solution in the vertical plane: the field is marched outwards in small range steps with the split-step Fourier method (wide-angle propagator). Ground and buildings are perfectly conducting boundaries; canopy is an absorbing layer; the Earth’s curvature enters as a refractive term. Verified in the lab against the exact knife edge (within 0.1–0.5 dB) and two-ray reflection (within 0.03 dB). Limits: one-way (no reflection back from walls) and 2D (no paths around the sides).',
    vars: [['u', 'reduced field √x·E·e^{−ikx}'], ['k', 'wavenumber 2π/λ'], ['p', 'vertical wavenumber'], ['A', 'loss beyond free space, against a run without ground']],
    links: [['M. Levy, Parabolic Equation Methods for Electromagnetic Wave Propagation (IET, 2000)', 'https://doi.org/10.1049/PBEW045E'], ['Wikipedia: Split-step method', 'https://en.wikipedia.org/wiki/Split-step_method'], ['Wikipedia: Parabolic equation', 'https://en.wikipedia.org/wiki/Parabolic_equation']],
    code: 'src/lab/pe.js',
  },
  {
    id: 'knife', title: 'Exact knife edge (Fresnel integrals)',
    tex: String.raw`\frac{E}{E_0} = \frac{1 + i}{2}\int_{\nu}^{\infty} e^{-i\pi t^2/2}\,dt,\qquad L = -20\log_{10}\left|\frac{E}{E_0}\right|`,
    about: 'The Fresnel–Kirchhoff solution for one infinitely thin edge in free space; J(ν) in the model approximates it.',
    vars: [['ν', 'diffraction parameter of the edge'], ['C, S', 'Fresnel integrals']],
    links: [[SRC.p526.label + ' §4.1, eq. 30', SRC.p526.url], ['Wikipedia: Fresnel integral', WIKI.fresnelInt.url], ['Wikipedia: Knife-edge effect', WIKI.knife.url]],
    code: 'src/lab/reference.js knifeEdgeExact()',
  },
  {
    id: 'tworay', title: 'Two rays over flat ground',
    tex: String.raw`A = -20\log_{10}\left|1 + \frac{r_1}{r_2}\,\Gamma(\psi)\,e^{-ik(r_2 - r_1)}\right|,\qquad \varepsilon_c = \varepsilon_r - j\,60\,\sigma\lambda`,
    about: 'The direct ray and its reflection from a smooth ground. Γ from the Fresnel equations; at grazing incidence it tends to −1 for any polarisation. Beyond 4πh_t h_r/λ the loss grows 40 dB per decade.',
    vars: [['r₁, r₂', 'lengths of the direct and reflected rays (m)'], ['Γ', 'reflection coefficient'], ['ψ', 'grazing angle'], ['ε_r, σ', 'relative permittivity, conductivity (S/m)']],
    links: [[SRC.p527.label + ' eq. 1b', SRC.p527.url], ['Wikipedia: Two-ray ground-reflection model', 'https://en.wikipedia.org/wiki/Two-ray_ground-reflection_model'], ['Wikipedia: Fresnel equations', 'https://en.wikipedia.org/wiki/Fresnel_equations']],
    code: 'src/lab/reference.js twoRay()',
  },
  {
    id: 'multi', title: 'Deygout and Epstein–Peterson (several edges)',
    tex: String.raw`L_{\text{Deygout}} = J(\nu_{\text{main}}) + L(\text{t} \to \text{main}) + L(\text{main} \to \text{r}),\qquad L_{\text{EP}} = \sum_i J(\nu_i \text{ against its neighbours})`,
    about: 'Classic constructions for several knife edges: Deygout takes the worst edge and recurses on both sides (tends to overestimate); Epstein–Peterson sums each edge against the line joining its neighbours (tends to underestimate when edges are close).',
    vars: [['ν', 'diffraction parameters of the edges']],
    links: [['J. Deygout, IEEE Trans. Antennas Propag. 14 (1966) 480', 'https://doi.org/10.1109/TAP.1966.1138719'], ['J. Epstein, D. W. Peterson, Proc. IRE 41 (1953) 595', 'https://doi.org/10.1109/JRPROC.1953.274401'], ['Wikipedia: Knife-edge effect', WIKI.knife.url]],
    code: 'src/lab/reference.js deygout(), epsteinPeterson()',
  },
  {
    id: 'rounded', title: 'Rounded obstacle',
    tex: String.raw`A = J(\nu) + T(m, n),\quad m = \frac{R\,(d_1 + d_2)/(d_1 d_2)}{(\pi R/\lambda)^{1/3}},\quad n = \frac{h\,(\pi R/\lambda)^{2/3}}{R}`,
    about: 'A smooth crest of radius R loses more than a sharp edge of the same height: T grows with the crest’s radius and the depth of the shadow. T = 7.2m^{1/2} − (2 − 12.5n)m + 3.6m^{3/2} − 0.8m² for mn ≤ 4, and −6 − 20 log(mn) + 7.2m^{1/2} − (2 − 17n)m + 3.6m^{3/2} − 0.8m² above.',
    vars: [['R', 'radius of curvature of the crest (m)'], ['h', 'crest above the direct ray (m)']],
    links: [[SRC.p526.label + ' §4.2, eq. 32–36', SRC.p526.url]],
    code: 'src/lab/reference.js roundedObstacle()',
  },
  {
    id: 'screen', title: 'A finite building in 3D (Kirchhoff, Babinet)',
    tex: String.raw`\frac{E}{E_0} = 1 - \frac{i}{2}\,I(\nu_{y1}, \nu_{y2})\,I(-\infty, \nu_z),\qquad I(a, b) = \int_a^b e^{-i\pi t^2/2}\,dt`,
    about: 'The field behind a rectangular screen is free space minus what would pass through a hole of the same shape. It includes the diffraction around the sides that a vertical-plane model leaves out.',
    vars: [['ν_y', 'lateral edges in Fresnel units'], ['ν_z', 'the roof edge in Fresnel units']],
    links: [[SRC.p526.label + ' §5.2', SRC.p526.url], ['Wikipedia: Babinet’s principle', 'https://en.wikipedia.org/wiki/Babinet%27s_principle'], ['Wikipedia: Kirchhoff’s diffraction formula', 'https://en.wikipedia.org/wiki/Kirchhoff%27s_diffraction_formula']],
    code: 'src/lab/reference.js finiteScreen()',
  },
  {
    id: 'wi', title: 'COST-231 Walfisch–Ikegami',
    tex: String.raw`L_b = L_0 + L_{rts} + L_{msd},\quad L_{rts} = -16.9 - 10\log w + 10\log f + 20\log\Delta h_{\text{Mobile}} + L_{ori},\quad L_{msd} = L_{bsh} + k_a + k_d\log d + k_f\log f - 9\log b`,
    about: 'Rows of buildings: free space, the final diffraction from the last roof down into the street (Ikegami), and the multi-screen loss over the rows before it (Walfisch–Bertoni). Fitted to European city measurements, 800–2000 MHz, d 0.02–5 km.',
    vars: [['w, b', 'street width and building spacing (m)'], ['Δh', 'heights relative to the roofs (m)'], ['L_ori', 'street orientation term']],
    links: [[SRC.cost231.label + ' §4.4.1', SRC.cost231.url]],
    code: 'src/lab/reference.js cost231WI()',
  },
  {
    id: 'hata', title: 'Okumura–Hata and COST-231 Hata',
    tex: String.raw`L = 69.55 + 26.16\log f - 13.82\log h_b - a(h_m) + (44.9 - 6.55\log h_b)\log d_{\text{km}}`,
    about: 'Empirical fits to Okumura’s Tokyo measurements (150–1500 MHz; COST-231 extends it to 2 GHz with 46.3 + 33.9 log f). A city-wide median, not a path model.',
    vars: [['h_b, h_m', 'base and mobile antenna heights (m)'], ['a(h_m)', 'mobile antenna correction']],
    links: [[SRC.cost231.label + ' §4.4', SRC.cost231.url], ['Wikipedia: Hata model', 'https://en.wikipedia.org/wiki/Hata_model'], ['Wikipedia: COST Hata model', 'https://en.wikipedia.org/wiki/COST_Hata_model'], ['Wikipedia: Okumura model', 'https://en.wikipedia.org/wiki/Okumura_model']],
    code: 'src/lab/reference.js hata()',
  },
  {
    id: 'p833', title: 'Vegetation, one terminal in woodland',
    tex: String.raw`A_{ev} = A_m\left[1 - e^{-d\gamma/A_m}\right],\qquad A_m = A_1 f^{\alpha}`,
    about: 'Loss grows with depth at γ dB/m at first, then saturates at A_m, when most energy comes over the canopy rather than through it. The lab uses the Mulhouse data set of §2.1 (A₁ = 1.15 dB, α = 0.43, measured 900–2200 MHz).',
    vars: [['d', 'path length in woodland (m)'], ['γ', 'specific attenuation for short paths (dB/m)'], ['A_m', 'maximum attenuation (dB)']],
    links: [[SRC.p833.label + ' §2.1, eq. 1–2', SRC.p833.url]],
    code: 'src/lab/reference.js p833()',
  },
];

export async function start() {
  const el = document.createElement('div');
  el.className = 'ref-page';
  const toc = [...GROUPS.map(([g, n]) => `<a href="#g-${g}">${n}</a>`), '<a href="#g-refs">Reference models (the lab)</a>', '<a href="#g-check">How this was checked</a>'].join('');
  const card = (e) => `<div class="eq-card" id="eq-${e.id}">
      <h3>${esc(e.title)}</h3>
      <div class="eq">${K(e.tex)}</div>
      <p>${esc(e.about)}</p>
      <table class="eq-vars"><tbody>${e.vars.map(([s, m, u]) => `<tr><td>${K(s, false)}</td><td>${esc(m)}</td><td class="u">${esc(u || '')}</td></tr>`).join('')}</tbody></table>
      ${linksHtml(e, esc)}
    </div>`;
  const groups = GROUPS.map(([g, n]) => `<h2 id="g-${g}">${n}</h2>${EQUATIONS.filter((e) => e.group === g).map(card).join('')}`).join('');
  const refs = REFERENCE_MODELS.map((r) => `<div class="eq-card" id="ref-${r.id}">
      <h3>${esc(r.title)}</h3><div class="eq">${K(r.tex)}</div><p>${esc(r.about)}</p>
      <table class="eq-vars"><tbody>${r.vars.map(([s, m]) => `<tr><td>${esc(s)}</td><td>${esc(m)}</td></tr>`).join('')}</tbody></table>
      <div class="eq-src"><span>Source: ${r.links.map(([l, u]) => `<a href="${u}" target="_blank" rel="noopener">${esc(l)}</a>`).join(', ')}</span><span>Code: <code>${esc(r.code)}</code></span></div></div>`).join('');
  el.innerHTML = `<div class="ref-wrap">
    <nav class="ref-toc" aria-label="Contents">${toc}</nav>
    <main class="ref-main">
      <div class="ref-top"><a class="lab-btn" href="./">${ICON.back}Menu</a><a class="lab-btn" href="./?play=sandbox">Equation sandbox</a><a class="lab-btn" href="./?play=lab">Propagation lab</a></div>
      <h1>Model reference</h1>
      <p>Every equation the coverage simulation uses, in the order it applies them to one path from an antenna to a receiver. The map is computed on the GPU (src/rf/engine.js); the same equations run on the CPU for single paths (src/rf/path.js and src/rf/physics.js), and the two agree to a few hundredths of a dB. Each card names the clause of the edition the code follows, links the primary source and a plainer explanation, and the file that computes it. In the <a href="./?play=sandbox">equation sandbox</a> the same cards show the numbers of any path you click.</p>
      ${groups}
      <h2 id="g-refs">Reference models (the lab)</h2>
      <p>These are not part of the simulation. The propagation lab computes them on its synthetic scenarios to judge the simulation: each holds exactly (or is the accepted engineering standard) for the geometry it is used on.</p>
      ${refs}
      <h2 id="g-check">How this was checked</h2>
      <p>Each equation above was checked constant by constant against the cited edition of its source (ITU-R P.525-5, P.526-16, P.527-6, P.833-10; 3GPP TR 38.901 V17, TR 36.814, TR 36.942, TS 36.213, TS 36.214; COST 231 ch. 4), and the GPU shader against the CPU code. No formula was found wrong. Choices that are the model’s own rather than a standard’s are said so on their cards: the power sum of the diffracted and scattered urban paths, the Shannon parameters, the 25 m indoor limit, the ground constants. Two sources could not be read in the original: Weissberger’s 1982 report (the formula matches its standard published form) and the ground values’ attribution.</p>
      <p>How the equations behave together, on scenarios where the right answer is known, is the subject of the <a href="./?play=lab">propagation lab</a> and of <code>docs/propagation-validation.md</code>.</p>
    </main></div>`;
  document.body.appendChild(el);
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
}
