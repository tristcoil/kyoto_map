// Every equation of the coverage model, in the order the simulation applies them, with its variables, units,
// where it lives in the code, its primary source and a readable explanation (Wikipedia). The model reference
// page shows them; the equation sandbox shows them with the numbers of the path being looked at, computed by
// the same code the map uses (src/rf/path.js → src/rf/physics.js; the GPU shader mirrors it, src/rf/engine.js).
//
// eq.tex: the equation (KaTeX). eq.vars: [symbol, meaning, unit, value(t, c) → number|string (optional)].
// eq.num(t, c): the equation with the path's numbers and the result (KaTeX), t: a traced path, c: context
// ({ model, band, lab }). eq.value(t, c): the result shown in the heading.

const f1 = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v < 0 && Math.abs(v) >= 0.5 * 10 ** -d ? '-' : ''}${Math.abs(v).toFixed(d)}`);
const f2 = (v) => f1(v, 2), f0 = (v) => f1(v, 0);
const lg = Math.log10;

// ---------------------------------------------------------------- sources (one place, so links stay consistent)
export const SRC = {
  // the exact editions the code follows (each equation's clause is named in its card)
  p525: { label: 'ITU-R P.525-5 (free space)', url: 'https://www.itu.int/dms_pubrec/itu-r/rec/p/R-REC-P.525-5-202411-I!!PDF-E.pdf' },
  p526: { label: 'ITU-R P.526-16 (diffraction)', url: 'https://www.itu.int/dms_pubrec/itu-r/rec/p/R-REC-P.526-16-202511-I!!PDF-E.pdf' },
  m2135: { label: 'ITU-R M.2135-1 (IMT-Advanced channel models, Table A1-2)', url: 'https://www.itu.int/dms_pub/itu-r/opb/rep/R-REP-M.2135-1-2009-PDF-E.pdf' },
  p2108: { label: 'ITU-R P.2108 (clutter loss; §3.1 is P.1812 §4.7)', url: 'https://www.itu.int/rec/R-REC-P.2108/en' },
  deygout: { label: 'Deygout, Multiple knife-edge diffraction of microwaves, IEEE Trans. AP-14(4), 1966', url: 'https://doi.org/10.1109/TAP.1966.1138719' },
  p453: { label: 'ITU-R P.453 (refractivity, k = 4/3)', url: 'https://www.itu.int/rec/R-REC-P.453/en' },
  p527: { label: 'ITU-R P.527-6 (ground constants)', url: 'https://www.itu.int/dms_pubrec/itu-r/rec/p/R-REC-P.527-6-202109-I!!PDF-E.pdf' },
  p833: { label: 'ITU-R P.833-10 (vegetation)', url: 'https://www.itu.int/dms_pubrec/itu-r/rec/p/R-REC-P.833-10-202109-I!!PDF-E.pdf' },
  p2109: { label: 'ITU-R P.2109 (building entry loss)', url: 'https://www.itu.int/rec/R-REC-P.2109/en' },
  tr38901: { label: '3GPP TR 38.901 V17 §7.4 (path loss, O2I)', url: 'https://www.etsi.org/deliver/etsi_tr/138900_138999/138901/17.00.00_60/tr_138901v170000p.pdf' },
  tr36814: { label: '3GPP TR 36.814 Table A.2.1.1-2 (antenna)', url: 'https://www.3gpp.org/ftp/Specs/archive/36_series/36.814/36814-900.zip' },
  tr36942: { label: '3GPP TR 36.942 Annex A.1 (Shannon)', url: 'https://www.etsi.org/deliver/etsi_tr/136900_136999/136942/19.00.00_60/tr_136942v190000p.pdf' },
  ts36213: { label: '3GPP TS 36.213 §7.2.3 (CQI)', url: 'https://www.etsi.org/deliver/etsi_ts/136200_136299/136213/19.05.00_60/ts_136213v190500p.pdf' },
  ts36214: { label: '3GPP TS 36.214 §5.1 (RSRP, RSRQ)', url: 'https://www.etsi.org/deliver/etsi_ts/136200_136299/136214/19.00.00_60/ts_136214v190000p.pdf' },
  weiss: { label: 'Weissberger 1982, ESD-TR-81-101', url: 'https://apps.dtic.mil/sti/citations/ADA118343' },
  cost231: { label: 'COST 231 final report, ch. 4', url: 'http://www.lx.it.pt/cost231/docs/PDFfiles/Chap4_pdf.ZIP' },
};
export const WIKI = {
  wavelength: { label: 'Wavelength', url: 'https://en.wikipedia.org/wiki/Wavelength' },
  eirp: { label: 'Effective radiated power', url: 'https://en.wikipedia.org/wiki/Effective_radiated_power' },
  pattern: { label: 'Radiation pattern', url: 'https://en.wikipedia.org/wiki/Radiation_pattern' },
  beamwidth: { label: 'Beamwidth', url: 'https://en.wikipedia.org/wiki/Beamwidth' },
  tilt: { label: 'Beam tilt', url: 'https://en.wikipedia.org/wiki/Beam_tilt' },
  fspl: { label: 'Free-space path loss', url: 'https://en.wikipedia.org/wiki/Free-space_path_loss' },
  fresnel: { label: 'Fresnel zone', url: 'https://en.wikipedia.org/wiki/Fresnel_zone' },
  knife: { label: 'Knife-edge effect', url: 'https://en.wikipedia.org/wiki/Knife-edge_effect' },
  fresnelInt: { label: 'Fresnel integral', url: 'https://en.wikipedia.org/wiki/Fresnel_integral' },
  diffraction: { label: 'Diffraction', url: 'https://en.wikipedia.org/wiki/Diffraction' },
  horizon: { label: 'Radio horizon', url: 'https://en.wikipedia.org/wiki/Radio_horizon' },
  bulge: { label: 'Earth bulge', url: 'https://en.wikipedia.org/wiki/Earth_bulge' },
  los: { label: 'Line-of-sight propagation', url: 'https://en.wikipedia.org/wiki/Line-of-sight_propagation' },
  pathloss: { label: 'Path loss', url: 'https://en.wikipedia.org/wiki/Path_loss' },
  logdist: { label: 'Log-distance path loss model', url: 'https://en.wikipedia.org/wiki/Log-distance_path_loss_model' },
  multipath: { label: 'Multipath propagation', url: 'https://en.wikipedia.org/wiki/Multipath_propagation' },
  weiss: { label: "Weissberger's model", url: 'https://en.wikipedia.org/wiki/Weissberger%27s_model' },
  penetration: { label: 'Radio propagation (indoor)', url: 'https://en.wikipedia.org/wiki/Radio_propagation' },
  indoor: { label: 'ITU model for indoor attenuation', url: 'https://en.wikipedia.org/wiki/ITU_model_for_indoor_attenuation' },
  rsrp: { label: 'Reference Signal Received Power', url: 'https://en.wikipedia.org/wiki/Reference_Signal_Received_Power' },
  noise: { label: 'Johnson–Nyquist noise', url: 'https://en.wikipedia.org/wiki/Johnson%E2%80%93Nyquist_noise' },
  nf: { label: 'Noise figure', url: 'https://en.wikipedia.org/wiki/Noise_figure' },
  sinr: { label: 'SINR', url: 'https://en.wikipedia.org/wiki/Signal-to-interference-plus-noise_ratio' },
  shannon: { label: 'Shannon–Hartley theorem', url: 'https://en.wikipedia.org/wiki/Shannon%E2%80%93Hartley_theorem' },
  normal: { label: 'Normal distribution (CDF)', url: 'https://en.wikipedia.org/wiki/Normal_distribution#Cumulative_distribution_function' },
  shadow: { label: 'Fading (shadowing)', url: 'https://en.wikipedia.org/wiki/Fading' },
  decibel: { label: 'Decibel (adding powers)', url: 'https://en.wikipedia.org/wiki/Decibel' },
  sector: { label: 'Sector antenna', url: 'https://en.wikipedia.org/wiki/Sector_antenna' },
  propmodel: { label: 'Radio propagation model', url: 'https://en.wikipedia.org/wiki/Radio_propagation_model' },
  groundwave: { label: 'Ground wave', url: 'https://en.wikipedia.org/wiki/Ground_wave' },
  se: { label: 'Spectral efficiency', url: 'https://en.wikipedia.org/wiki/Spectral_efficiency' },
};

// ---------------------------------------------------------------- the equations
// group: the stage of the pipeline; code: where the computation is
export const GROUPS = [
  ['radio', 'Signal and antenna'], ['free', 'Free space'], ['terrain', 'Terrain diffraction'], ['earth', 'The curved Earth'],
  ['urban', 'Buildings and streets'], ['trees', 'Trees and indoors'], ['budget', 'Link budget'], ['quality', 'Quality and speed'],
];

// the side terms of the sides card: a side not traced (none within 150 m, or it cannot lower the loss) shows as –
const sideL = (x) => (x === null || x === undefined ? '–' : f1(x));
const sideW = (e) => (e.w === null ? 'none' : f1(e.w));
const sideNu = (e) => (e.deygout?.main ? [e.deygout.main.nu, e.deygout.nuR, e.deygout.nuT].map((v) => (v === null ? '–' : f2(v))).join(', ') : '–');
const sideG = (e) => (e.deygout?.main ? `${f2(e.deygout.gR)}, ${f2(e.deygout.gT)}` : '–');
const sideTerm = (e, g) => (e.L === null ? '0' : String.raw`${f2(g)}\times 10^{-(${f1(e.Llat)} + ${f1(e.Lv)})/10}`);

export const EQUATIONS = [
  // ------------------------------------------------------------ radio
  {
    id: 'lambda', group: 'radio', title: 'Wavelength',
    tex: String.raw`\lambda = \frac{c}{f}`,
    vars: [[String.raw`c`, 'speed of light', 'm/s', () => '299 792 458'], [String.raw`f`, 'carrier frequency', 'MHz', (t) => f0(t.f)], [String.raw`\lambda`, 'wavelength', 'm', (t) => f1(t.lam, 3)]],
    about: 'Every diffraction and Fresnel-zone term scales with the wavelength: obstacles look “bigger” to shorter waves.',
    num: (t) => String.raw`\lambda = \frac{299\,792\,458}{${f0(t.f)}\times10^{6}} = ${f1(t.lam, 3)}\ \mathrm{m}`,
    value: (t) => `${f1(t.lam, 3)} m`,
    code: 'src/rf/physics.js lambda()', sources: [], wiki: ['wavelength'],
  },
  {
    id: 'antH', group: 'radio', title: 'Antenna pattern, horizontal',
    tex: String.raw`A_H(\varphi) = -\min\!\left[12\left(\frac{\varphi}{\varphi_{3\mathrm{dB}}}\right)^{2},\ A_m\right]`,
    vars: [[String.raw`\varphi`, 'angle between the antenna’s azimuth and the receiver', '°', (t) => f1(t.antenna.phi)], [String.raw`\varphi_{3\mathrm{dB}}`, 'horizontal half-power beamwidth', '°', (t) => f0(t.antenna.bwH)], [String.raw`A_m`, 'front-to-back ratio (maximum attenuation)', 'dB', (t, c) => f0(c.model.ftb)]],
    about: 'A parabola in dB around the boresight, floored at the front-to-back ratio. Omnidirectional antennas skip it.',
    num: (t, c) => (t.antenna.omni ? String.raw`\text{omnidirectional: } A_H = 0` : String.raw`A_H = -\min\!\left[12\left(\frac{${f1(t.antenna.phi)}}{${f0(t.antenna.bwH)}}\right)^{2},\ ${f0(c.model.ftb)}\right] = ${f1(t.antenna.aH)}\ \mathrm{dB}`),
    value: (t) => `${f1(t.antenna.aH)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG', sources: ['tr36814'], wiki: ['sector', 'pattern', 'beamwidth'],
  },
  {
    id: 'antV', group: 'radio', title: 'Antenna pattern, vertical (with downtilt)',
    tex: String.raw`A_V(\theta) = -\min\!\left[12\left(\frac{\theta - \theta_{\mathrm{tilt}}}{\theta_{3\mathrm{dB}}}\right)^{2},\ SLA_V\right],\qquad \theta = \arctan\frac{h_{\mathrm{tx}} - h_{\mathrm{rx}}}{d}`,
    vars: [[String.raw`\theta`, 'depression angle from the antenna to the receiver', '°', (t) => f2(t.antenna.elev)], [String.raw`\theta_{\mathrm{tilt}}`, 'downtilt', '°', (t) => f1(t.antenna.tilt)], [String.raw`\theta_{3\mathrm{dB}}`, 'vertical half-power beamwidth', '°', (t) => f1(t.antenna.bwV)], [String.raw`SLA_V`, 'side-lobe level limit', 'dB', (t, c) => f0(c.model.slaV)], [String.raw`h_{\mathrm{tx}}, h_{\mathrm{rx}}`, 'antenna and receiver heights above sea level', 'm', (t) => `${f1(t.tx.h)}, ${f1(t.rx.h)}`]],
    about: 'The main beam points slightly down so that it lands at the cell edge; right under the mast the receiver sits in the weaker lower side lobes.',
    num: (t, c) => String.raw`A_V = -\min\!\left[12\left(\frac{${f2(t.antenna.elev)} - ${f1(t.antenna.tilt)}}{${f1(t.antenna.bwV)}}\right)^{2},\ ${f0(c.model.slaV)}\right] = ${f1(t.antenna.aV)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.antenna.aV)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG', sources: ['tr36814'], wiki: ['pattern', 'tilt'],
  },
  {
    id: 'ant', group: 'radio', title: 'Antenna pattern, combined',
    tex: String.raw`A(\varphi,\theta) = -\min\!\left[-\big(A_H(\varphi) + A_V(\theta)\big),\ A_m\right]`,
    vars: [[String.raw`A`, 'gain relative to the antenna’s peak', 'dB', (t) => f1(t.antenna.a)]],
    about: 'The two cuts add in dB, and the total never falls below the front-to-back ratio.',
    num: (t, c) => String.raw`A = -\min\!\left[-(${f1(t.antenna.aH)} + ${f1(t.antenna.aV)}),\ ${f0(c.model.ftb)}\right] = ${f1(t.antenna.a)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.antenna.a)} dB`,
    code: 'src/rf/physics.js antennaPattern()', sources: ['tr36814'], wiki: ['pattern'],
  },
  {
    id: 'eirp', group: 'radio', title: 'Radiated power towards the receiver',
    tex: String.raw`\mathit{EIRP}_{RE} = P_{RE} + G + A(\varphi,\theta)`,
    vars: [[String.raw`P_{RE}`, 'reference-signal power per resource element at the antenna port', 'dBm', (t) => f1(t.antenna.pRE)], [String.raw`G`, 'antenna peak gain', 'dBi', (t) => f1(t.antenna.gain)], [String.raw`\mathit{EIRP}_{RE}`, 'radiated power per resource element towards the receiver', 'dBm', (t) => f1(t.antenna.eirp)]],
    about: 'RSRP is a power per resource element (one 15 or 30 kHz subcarrier), so the budget starts from the power per resource element, not the total carrier power.',
    num: (t) => String.raw`\mathit{EIRP}_{RE} = ${f1(t.antenna.pRE)} + ${f1(t.antenna.gain)} + (${f1(t.antenna.a)}) = ${f1(t.antenna.eirp)}\ \mathrm{dBm}`,
    value: (t) => `${f1(t.antenna.eirp)} dBm`,
    code: 'src/rf/path.js tracePath()', sources: ['ts36214'], wiki: ['eirp'],
  },
  // ------------------------------------------------------------ free space
  {
    id: 'fspl', group: 'free', title: 'Free-space loss',
    tex: String.raw`L_{bf} = 20\log_{10} d_{3D} + 20\log_{10} f - 27.55,\qquad d_{3D} = \sqrt{d^2 + (h_{\mathrm{tx}} - h_{\mathrm{rx}})^2}`,
    vars: [[String.raw`d_{3D}`, 'straight-line distance antenna → receiver', 'm', (t) => f1(t.d3)], [String.raw`f`, 'frequency', 'MHz', (t) => f0(t.f)], [String.raw`L_{bf}`, 'basic free-space loss (isotropic antennas)', 'dB', (t) => f1(t.fspl)]],
    about: 'The wave spreads over a growing sphere: 6 dB more loss for every doubling of distance or frequency. P.525 writes it 32.45 + 20 log f(MHz) + 20 log d(km), the same thing in other units.',
    num: (t) => String.raw`L_{bf} = 20\log_{10}${f1(t.d3)} + 20\log_{10}${f0(t.f)} - 27.55 = ${f1(t.fspl)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.fspl)} dB`,
    code: 'src/rf/physics.js fspl()', sources: ['p525'], wiki: ['fspl', 'pathloss'],
  },
  {
    id: 'fresnel', group: 'free', title: 'First Fresnel zone',
    tex: String.raw`r_1 = \sqrt{\frac{\lambda\, d_1 d_2}{d_1 + d_2}}`,
    vars: [[String.raw`d_1, d_2`, 'distances from a point on the path to its two ends', 'm'], [String.raw`r_1`, 'radius of the first Fresnel ellipsoid there', 'm', (t) => f1(Math.sqrt((t.lam * t.D) / 4))]],
    about: 'Most of the energy travels inside this ellipsoid around the direct ray. An obstacle that intrudes into it causes loss even before it blocks the line of sight. The value shown is at mid-path.',
    num: (t) => String.raw`r_1(\text{mid-path}) = \sqrt{\frac{${f1(t.lam, 3)}\times ${f0(t.D / 2)}\times ${f0(t.D / 2)}}{${f0(t.D)}}} = ${f1(Math.sqrt((t.lam * t.D) / 4))}\ \mathrm{m}`,
    value: (t) => `${f1(Math.sqrt((t.lam * t.D) / 4))} m at mid-path`,
    code: 'src/rf/physics.js fresnelRadius()', sources: ['p526'], wiki: ['fresnel'],
  },
  // ------------------------------------------------------------ terrain
  {
    id: 'nu', group: 'terrain', title: 'Diffraction parameter ν',
    tex: String.raw`\nu = h\sqrt{\frac{2}{\lambda}\left(\frac{1}{d_1} + \frac{1}{d_2}\right)}`,
    vars: [[String.raw`h`, 'height of the obstacle’s top above the direct ray (negative: below it)', 'm'], [String.raw`d_1, d_2`, 'distances from the obstacle to the two ends', 'm'], [String.raw`\nu`, 'the obstruction in Fresnel units', '—', (t) => f2(t.dsm.point?.v)]],
    about: 'ν folds height, distances and wavelength into one number: ν = 0 is an edge exactly on the ray (6 dB loss), ν = −0.78 is where loss begins, ν = 2 is well into the shadow.',
    num: (t) => (t.dsm.point ? String.raw`\nu_{\text{decisive}} = ${f2(t.dsm.point.v)}\quad(\text{at } ${f0(t.D - t.dsm.point.d * 1000)}\ \mathrm{m}\text{ from the antenna})` : String.raw`\text{no obstacle on this path}`),
    value: (t) => (t.dsm.point ? `ν = ${f2(t.dsm.point.v)}` : '—'),
    code: 'src/rf/physics.js fresnelNu(), bullington() (eq. 51)', sources: ['p526'], wiki: ['knife', 'fresnel'],
  },
  {
    id: 'J', group: 'terrain', title: 'Knife-edge loss J(ν)',
    tex: String.raw`J(\nu) = 6.9 + 20\log_{10}\!\left(\sqrt{(\nu - 0.1)^2 + 1} + \nu - 0.1\right),\qquad \nu > -0.78`,
    vars: [[String.raw`J`, 'loss of one ideal, infinitely thin edge', 'dB', (t) => f1(t.dsm.Luc)]],
    about: 'An approximation (within about 0.5 dB) of the exact Fresnel-integral solution for a single sharp edge. The propagation lab’s knife-edge scenario compares it with the exact solution.',
    num: (t) => (t.dsm.point ? String.raw`J(${f2(t.dsm.point.v)}) = ${f1(t.dsm.Luc)}\ \mathrm{dB}` : String.raw`J = 0`),
    value: (t) => `${f1(t.dsm.Luc)} dB`,
    code: 'src/rf/physics.js knifeEdge() (P.526 eq. 31)', sources: ['p526'], wiki: ['knife', 'fresnelInt'],
  },
  {
    id: 'bull', group: 'terrain', title: 'Bullington: one equivalent edge for the whole profile',
    tex: String.raw`S_{tim} = \max_i \frac{h_i + 500\,C_e d_i(d - d_i) - h_{ts}}{d_i},\quad S_{rim} = \max_i \frac{h_i + 500\,C_e d_i(d - d_i) - h_{rs}}{d - d_i},\quad d_b = \frac{h_{rs} - h_{ts} + S_{rim}\, d}{S_{tim} + S_{rim}}`,
    vars: [[String.raw`h_i, d_i`, 'height (m) and distance (km) of each profile point', ''], [String.raw`h_{ts}, h_{rs}`, 'the two terminals’ heights above sea level', 'm', (t) => `${f1(t.rx.h)}, ${f1(t.tx.h)}`], [String.raw`C_e`, 'effective Earth curvature 1/a_e', '1/km', () => '1.18e-4'], [String.raw`S_{tim}, S_{rim}`, 'steepest slope from each terminal to the profile', 'm/km', (t) => (t.dsm.los ? 'line of sight' : `${f1(t.dsm.Stim)}, ${f1(t.dsm.Srim)}`)], [String.raw`d_b`, 'where the two horizon lines meet: the equivalent edge', 'km']],
    about: 'The horizon line from each end over the highest obstacle it sees; where the two lines cross stands one knife edge that replaces all the obstacles. With line of sight, the point with the largest ν is used instead. Here the terminal t is the receiver and r the antenna, as in the code. The profile is sampled every 5 m near the receiver and up to 20 m farther out, where a 20 m grid of maximum heights serves as a bound; wherever that bound could reach the ray (ν > −0.78), or terrain comes near it, the step is re-sampled every 5 m, so streets stay open and crests are not clipped.',
    num: (t) => (t.dsm.los ? String.raw`\text{line of sight: } \nu_{\max} = ${f2(t.dsm.point?.v ?? -9)}` : String.raw`S_{tim} = ${f1(t.dsm.Stim)},\ S_{rim} = ${f1(t.dsm.Srim)}\ \Rightarrow\ d_b = ${f2(t.dsm.point.d)}\ \mathrm{km},\ \nu_b = ${f2(t.dsm.point.v)}`),
    value: (t) => (t.dsm.los ? 'line of sight' : `edge at ${f0(t.D - t.dsm.point.d * 1000)} m`),
    code: 'src/rf/physics.js bullington() (P.526 eq. 49-56)', sources: ['p526'], wiki: ['diffraction'],
  },
  {
    id: 'taper', group: 'terrain', title: 'Tapered correction',
    tex: String.raw`L_{b} = L_{uc} + \left[1 - e^{-L_{uc}/6}\right]\left(10 + 0.02\,d\right)`,
    vars: [[String.raw`L_{uc}`, 'the equivalent edge’s knife-edge loss J(ν_b)', 'dB', (t) => f1(t.dsm.Luc)], [String.raw`d`, 'path length', 'km', (t) => f2(t.D / 1000)], [String.raw`L_b`, 'Bullington loss', 'dB', (t) => f1(t.dsm.Lb)]],
    about: 'P.526 adds up to 10 dB (+0.02 dB/km) once the path is obstructed: one ideal edge underestimates real terrain, which is rounded and has several obstacles. It is why the lab finds the model 3–5 dB above an ideal knife edge.',
    num: (t) => String.raw`L_b = ${f1(t.dsm.Luc)} + \left[1 - e^{-${f1(t.dsm.Luc)}/6}\right](10 + 0.02\times${f2(t.D / 1000)}) = ${f1(t.dsm.Lb)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.dsm.Lb)} dB`,
    code: 'src/rf/physics.js bullington() (P.526 eq. 57)', sources: ['p526'], wiki: [],
  },
  // ------------------------------------------------------------ the curved Earth
  {
    id: 'ae', group: 'earth', title: 'Effective Earth radius',
    tex: String.raw`a_e = k\, a = \tfrac{4}{3}\times 6371\ \mathrm{km} = 8495\ \mathrm{km},\qquad b(d_1) = \frac{d_1 d_2}{2 a_e}`,
    vars: [[String.raw`k`, 'refraction factor of the standard atmosphere', '—', () => '4/3'], [String.raw`b`, 'Earth bulge between the ends at a point', 'm', (t) => f2((t.D / 2) ** 2 / (2 * 8494666.667))]],
    about: 'The atmosphere bends radio waves slightly down, so they reach a little farther than a straight line over the real Earth. Modelling the Earth as 4/3 larger with straight rays is the standard way to account for it.',
    num: (t) => String.raw`b(\text{mid-path}) = \frac{${f0(t.D / 2)}^2}{2\times 8\,494\,667} = ${f2((t.D / 2) ** 2 / (2 * 8494666.667))}\ \mathrm{m}`,
    value: (t) => `${f2((t.D / 2) ** 2 / (2 * 8494666.667))} m bulge`,
    code: 'src/rf/physics.js AE, CE', sources: ['p453', 'p526'], wiki: ['horizon', 'bulge'],
  },
  {
    id: 'dlos', group: 'earth', title: 'Radio horizon',
    tex: String.raw`d_{los} = \sqrt{2 a_e}\left(\sqrt{h_1} + \sqrt{h_2}\right)`,
    vars: [[String.raw`h_1, h_2`, 'antenna heights above the smooth surface fitted to the terrain', 'm', (t) => `${f1(t.terrain.smooth.hrsp)}, ${f1(t.terrain.smooth.htsp)}`], [String.raw`d_{los}`, 'longest line-of-sight distance', 'km', (t) => f1((Math.sqrt(2 * 8494666.667) * (Math.sqrt(Math.max(0.1, t.terrain.smooth.hrsp)) + Math.sqrt(Math.max(0.1, t.terrain.smooth.htsp)))) / 1000)]],
    about: 'Beyond this distance the receiver is below the horizon of a smooth Earth and the wave must diffract around the planet’s curve.',
    num: (t) => String.raw`d_{los} = \sqrt{2\times 8\,494\,667}\,(\sqrt{${f1(t.terrain.smooth.hrsp)}} + \sqrt{${f1(t.terrain.smooth.htsp)}}) = ${f1((Math.sqrt(2 * 8494666.667) * (Math.sqrt(Math.max(0.1, t.terrain.smooth.hrsp)) + Math.sqrt(Math.max(0.1, t.terrain.smooth.htsp)))) / 1000)}\ \mathrm{km}`,
    value: (t) => `${f1((Math.sqrt(2 * 8494666.667) * (Math.sqrt(Math.max(0.1, t.terrain.smooth.hrsp)) + Math.sqrt(Math.max(0.1, t.terrain.smooth.htsp)))) / 1000)} km`,
    code: 'src/rf/physics.js sphericalEarth() (P.526 eq. 21)', sources: ['p526'], wiki: ['horizon', 'los'],
  },
  {
    id: 'sph', group: 'earth', title: 'Smooth spherical-Earth diffraction',
    tex: String.raw`L_{sph} = \begin{cases} -\big[F(X) + G(Y_1) + G(Y_2)\big] & d \ge d_{los}\\ \left(1 - \dfrac{h}{h_{req}}\right) A_h & d < d_{los},\ h < h_{req}\end{cases}\qquad h_{req} = 0.552\sqrt{\frac{d_1 d_2 \lambda}{d}}`,
    vars: [[String.raw`X, Y`, 'normalised distance and heights (eq. 14–15)', '—'], [String.raw`F, G`, 'distance and height-gain terms (eq. 17–18), β = 1; ground ε = 15, σ = 0.005 S/m (“average ground”) sets the floor of G', 'dB'], [String.raw`h, h_{req}`, 'smallest ray clearance over the curved surface, and 0.552 Fresnel radii', 'm'], [String.raw`L_{sph}`, 'loss of the smooth curved surface', 'dB', (t) => f1(t.terrain.Lsph)]],
    about: 'Behind the horizon the field decays exponentially with distance (residue series, first term). Inside the horizon, a path whose clearance is less than 0.55 Fresnel radii is interpolated towards that value.',
    num: (t) => String.raw`L_{sph} = ${f1(t.terrain.Lsph)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.terrain.Lsph)} dB`,
    code: 'src/rf/physics.js sphericalEarth() (P.526 §3.1.1, §3.2, eq. 11–25)', sources: ['p526', 'p527'], wiki: ['horizon', 'groundwave'],
  },
  {
    id: 'Ld', group: 'earth', title: 'Terrain diffraction, the complete method',
    tex: String.raw`L_d = L_{ba} + \max\left(L_{sph} - L_{bs},\ 0\right)`,
    vars: [[String.raw`L_{ba}`, 'Bullington over the actual terrain', 'dB', (t) => f1(t.terrain.Lba)], [String.raw`L_{bs}`, 'Bullington over the fitted smooth surface', 'dB', (t) => f1(t.terrain.Lbs)], [String.raw`L_{sph}`, 'spherical Earth over that surface', 'dB', (t) => f1(t.terrain.Lsph)], [String.raw`L_d`, 'terrain loss', 'dB', (t) => f1(t.Lt)]],
    about: 'The terrain’s own obstacles (Bullington) plus whatever the Earth’s curvature adds beyond what Bullington already sees on a smooth surface.',
    num: (t) => String.raw`L_d = ${f1(t.terrain.Lba)} + \max(${f1(t.terrain.Lsph)} - ${f1(t.terrain.Lbs)},\ 0) = ${f1(t.terrain.L)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.Lt)} dB`,
    code: 'src/rf/physics.js generalPath() (P.526 §4.5.2, eq. 58–66)', sources: ['p526'], wiki: ['diffraction'],
  },
  {
    id: 'relief', group: 'earth', title: 'Terrain in the city: to the roofs, and below them',
    tex: String.raw`R_c = \min\!\left(1, \tfrac{n_b}{8}\right)\bar h_b,\qquad L_{d,large} = L_d\big(h_{rx} + \max(R_c - h_{UT},\ 0)\big),\qquad L_{d,loc} = L_d - L_{d,large}`,
    vars: [
      [String.raw`n_b`, 'how many of 40 samples within 100 m (5 rings × 8 directions) fall on a building', '—', (t) => (t.relief ? f0(t.relief.n) : '–')],
      [String.raw`\bar h_b`, 'their average height', 'm', (t) => (t.relief ? f1(t.relief.hMean) : '–')],
      [String.raw`R_c`, 'the representative clutter height: the height of the street’s scatterers (0 in open land)', 'm', (t) => (t.relief ? f1(t.relief.clutterH) : '–')],
      [String.raw`L_{d,large}`, 'the complete method to the receiver raised to R_c: what shadows the roofs as well', 'dB', (t) => f1(t.LtLarge)],
      [String.raw`L_{d,loc}`, 'the rest: relief below the roofs (an embankment, a river bank), which blocks the direct path only', 'dB', (t) => f1(t.LtLoc)],
    ],
    about: 'Relief near the receiver that stays below the roofs blocks the direct path, but not the field scattered by the buildings around the receiver; relief that also shadows the roofs (a ridge between the city and the antenna) shadows the scatterers too. ITU-R P.2108 §3.1 (the same method as P.1812 §4.7) calculates the path to the representative clutter height and adds the local clutter loss on top; the simulation takes its large-scale terrain loss the same way, to the receiver raised to the average roof height around (weighted by how built-up the surroundings are), and puts the rest with the buildings’ shadow, inside the sum with the scattered field E_s. A block of 6 m gives nearly the same answer whether it is in the terrain raster or the building raster. In open land R_c is 0 and nothing changes.',
    num: (t) => String.raw`R_c = ${f1(t.relief?.clutterH ?? 0)}\ \mathrm{m},\quad L_{d,large} = ${f1(t.LtLarge)},\quad L_{d,loc} = ${f1(t.Lt)} - ${f1(t.LtLarge)} = ${f1(t.LtLoc)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.LtLarge)} + ${f1(t.LtLoc)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG (surroundings, completeMethod, uRelief)', sources: ['p2108', 'p526'], wiki: ['propmodel'],
  },
  // ------------------------------------------------------------ urban
  {
    id: 'Eb', group: 'urban', title: 'What the buildings add (vertical plane)',
    tex: String.raw`E_b = \max\big(L_b(\text{terrain + buildings}) - L_{ba}(\text{terrain}),\ 0\big)`,
    vars: [[String.raw`E_b`, 'extra Bullington loss once roofs are part of the profile (over the roof only)', 'dB', (t) => f1(t.EbVertical ?? t.Eb)]],
    about: 'The same Bullington construction run twice: over the bare terrain and over terrain plus building heights. The difference is the rooftop diffraction, as seen in the vertical plane through the path; the next card adds the building’s sides.',
    num: (t) => String.raw`E_b = \max(${f1(t.dsm.Lb)} - ${f1(t.terrain.Lba)},\ 0) = ${f1(t.EbVertical ?? t.Eb)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.EbVertical ?? t.Eb)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG', sources: ['p526'], wiki: ['diffraction'],
  },
  {
    id: 'sides', group: 'urban', title: 'Around the building’s sides (finite-width obstacle)',
    tex: String.raw`E_b = \max\!\Big(-10\log_{10}\!\Big(10^{-L_{top}/10} + g\sum_{s = L,R} 10^{-(L_{lat,s} + L_{v,s})/10}\Big) - L_{ba},\ 0\Big),\qquad L_{lat} = J(\nu_m) + g_r J(\nu_{r}) + g_t J(\nu_{t})`,
    vars: [
      [String.raw`L_{top}`, 'Bullington over terrain and buildings: the path over the roof', 'dB', (t) => f1(t.sides?.top ?? t.dsm.Lb)],
      [String.raw`w_L, w_R`, 'how far the obstructing building reaches across the path on each side (largest of up to 17 cross-sections, to 0.005 m)', 'm', (t) => (t.sides ? `${sideW(t.sides.left)}, ${sideW(t.sides.right)}` : '–')],
      [String.raw`\nu_m, \nu_r, \nu_t`, 'Deygout over the corners (the vertices of the string stretched over the silhouette from the receiver to the antenna): the corner with the largest ν (the path as the line of sight), then the largest secondary corner towards the receiver and towards the antenna', '—', (t) => (t.sides ? `L: ${sideNu(t.sides.left)}; R: ${sideNu(t.sides.right)}` : '–')],
      [String.raw`g_r, g_t`, 'weight of a secondary corner: 0 within one 5 m cell of the main corner (the raster cannot resolve it), 1 from 15 m, linear between', '—', (t) => (t.sides ? `L: ${sideG(t.sides.left)}; R: ${sideG(t.sides.right)}` : '–')],
      [String.raw`g`, 'fade of the side paths: over the building’s shadow boundary (its ν from 0 to 0.78) and as its front face moves 10 → 20 m from the antenna', '—', (t) => (t.sides ? f2(t.sides.fade) : '–')],
      [String.raw`L_{lat,L}, L_{lat,R}`, 'the loss of bending round each side in the horizontal plane', 'dB', (t) => (t.sides ? `${sideL(t.sides.left.Llat)}, ${sideL(t.sides.right.Llat)}` : '–')],
      [String.raw`L_{v,L}, L_{v,R}`, 'Bullington with the tapered correction in the vertical plane under each way round: terrain and other buildings along it (it takes the place of L_ba for that path); not traced when the side cannot lower the loss', 'dB', (t) => (t.sides ? `${sideL(t.sides.left.Lv)}, ${sideL(t.sides.right.Lv)}` : '–')],
      [String.raw`E_b`, 'what the buildings add, roof and sides together', 'dB', (t) => f1(t.Eb)],
    ],
    about: 'A building is not infinitely wide: energy also bends round its two vertical sides. ITU-R P.526-16 §5.1 treats a finite-width obstacle as a top and two sides whose losses add as powers (eq. 72); a flat-roofed building is a double edge (§4.3), so each side is the building’s silhouette seen from above, not a thin screen. The obstructing building is the one with the largest ν (Deygout’s main edge on the main path). Its reach across the path is measured at up to 17 cross-sections between its front and back faces. Its corners are the vertices of the string stretched over that silhouette from the receiver to the antenna (points on a straight face are not corners), and Deygout’s method over them gives the loss round the side: a building crossed square-on has two corners (main plus a grazing second), one crossed diagonally a single corner. A secondary corner within one 5 m cell of the main one cannot be resolved by the raster and counts nothing; from 15 m it counts fully. The terrain and other buildings under each way round add their own vertical-plane loss. The side paths fade in over the building’s shadow boundary and as the building moves away from the antenna, so the map has no steps. Against the exact 2D solutions (parabolic equation, roof and both sides) the isolated building agrees within about 1 dB at 2.1 GHz square-on beyond 150 m behind it, +2 dB diagonally (the raster turns the tip into a 10 m flat).',
    num: (t) => (t.sides ? String.raw`E_b = \max\!\Big(-10\log_{10}\!\big(10^{-${f1(t.sides.top)}/10} + ${sideTerm(t.sides.left, t.sides.fade)} + ${sideTerm(t.sides.right, t.sides.fade)}\big) - ${f1(t.sides.Lba)},\ 0\Big) = ${f1(t.Eb)}\ \mathrm{dB}` : String.raw`\text{no building obstructs this path (or it reaches the antenna): } E_b = ${f1(t.Eb)}\ \mathrm{dB}`),
    value: (t) => `${f1(t.Eb)} dB`,
    code: 'src/rf/path.js silhouette(), lateralLoss(), sideProfile() · engine.js FRAG (same names, uSide)', sources: ['p526', 'deygout'], wiki: ['knife', 'diffraction'],
  },
  {
    id: 'horizon', group: 'urban', title: 'Behind terrain: the receiver’s horizon as a second edge',
    tex: String.raw`L_{43} = L_1 + \max(L_2 - T_c,\ 0),\quad T_c = \Big[12 - 20\log_{10}\frac{2}{1 - \alpha/\pi}\Big]\Big(\frac{q}{p}\Big)^{2p},\quad E_{bh} = \max\big(L_{43} + T(L_{43}) - L_{b,large},\ 0\big)`,
    vars: [
      [String.raw`E,\ S`, 'the large-scale path’s equivalent edge (Bullington over the terrain to the receiver raised to the roofs) and the receiver’s horizon (the steepest point it sees over terrain and buildings), m from the receiver', 'm', (t) => (t.E && t.horizon ? `${f0(t.E.s)}, ${f0(t.horizon.s)}` : '–')],
      [String.raw`p,\ q`, 'their ν against the direct path (eq. 42); the larger is the main edge, L1 its knife-edge loss; L2 the other’s, against the sub-path through the main edge', '—'],
      [String.raw`T_c`, 'eq. 41: corrects Deygout’s overestimate for the edges’ separation and heights (0–6 dB)', 'dB', (t) => (t.Tc === null || t.Tc === undefined ? '–' : f1(t.Tc))],
      [String.raw`T(L)`, 'the tapered correction of eq. 57, once over the sum', 'dB'],
      [String.raw`E_{bh}`, 'what the two edges give beyond the large-scale path’s Bullington loss', 'dB', (t) => f1(t.Ebh ?? 0)],
    ],
    about: 'Bullington’s single equivalent edge merges a ridge and the roofs near the receiver, and the roofs’ shadow disappears behind the ridge: against the exact 2D solution, a 45 m building behind a 40 m ridge came out 11–25 dB optimistic. ITU-R P.526-16 §4.3 treats two isolated edges: the main one (the larger ν) against the direct path, the other against the sub-path through it, with a correction for their separation. Here the two edges are the large-scale path’s equivalent edge and the receiver’s horizon; the tapered correction is applied once over the sum, as §4.5 applies it. It applies where the receiver’s horizon is a building (a terrain horizon is the terrain’s own edge, already counted), once the terrain loss to the roofs reaches 6 dB (in proportion below), and only where it gives more than the vertical-plane result. With it, the same case is within 1–9 dB of the exact solution, about the thick roof’s own residual.',
    num: (t) => (t.E && t.horizon && t.Ebh > 0 ? String.raw`E_{bh} = ${f1(t.Ebh)}\ \mathrm{dB}\quad(E\ ${f0(t.E.s)}\ \mathrm{m},\ S\ ${f0(t.horizon.s)}\ \mathrm{m\ from\ the\ receiver})` : String.raw`\text{no large-scale terrain shadows the roofs here: } E_{bh} = 0`),
    value: (t) => `${f1(t.Ebh ?? 0)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG (uRelief)', sources: ['p526'], wiki: ['knife', 'diffraction'],
  },
  {
    id: 'uma', group: 'urban', title: 'Urban macro path loss (scattering level)',
    tex: String.raw`PL'_{NLOS} = 13.54 + 39.08\log_{10} d_{3D} + 20\log_{10} f_c - 0.6\,(h_{UT} - 1.5),\qquad PL_{NLOS} = \max(PL_{LOS},\ PL'_{NLOS})`,
    vars: [[String.raw`f_c`, 'frequency', 'GHz', (t) => f2(t.f / 1000)], [String.raw`h_{UT}`, 'receiver height above ground', 'm', (t) => f1(t.rx.h - t.rx.ground)], [String.raw`PL_{LOS}`, 'line-of-sight model, 28 + 22 log d + 20 log f (40 log d beyond the breakpoint)', 'dB'], [String.raw`PL_{NLOS}`, 'median non-line-of-sight loss', 'dB', (t) => f1(t.plNlos)]],
    about: 'A median fitted to measurements in many cities: what arrives by reflections, scattering and diffraction around buildings when the direct path is blocked. Valid 10 m – 5 km, 0.5 – 100 GHz.',
    num: (t) => String.raw`PL_{NLOS} = ${f1(t.plNlos)}\ \mathrm{dB}\quad(d_{3D} = ${f0(t.d3)}\ \mathrm{m})`,
    value: (t) => `${f1(t.plNlos)} dB`,
    code: 'src/rf/physics.js umaNlos() (TR 38.901 Table 7.4.1-1)', sources: ['tr38901'], wiki: ['propmodel', 'logdist'],
  },
  {
    id: 'Es', group: 'urban', title: 'Scattered energy above free space',
    tex: String.raw`E_s = \max\left(PL_{NLOS} - L_{bf} + \Delta_s,\ 0\right)`,
    vars: [[String.raw`\Delta_s`, 'calibration offset of the scattering level', 'dB', (t, c) => f1(c.model.scatter)], [String.raw`E_s`, 'loss of the scattered path beyond free space', 'dB', (t) => f1(t.Es)]],
    about: 'The 3GPP median expressed as an excess over free space, so that it can be combined with the diffraction term.',
    num: (t, c) => String.raw`E_s = \max(${f1(t.plNlos)} - ${f1(t.fspl)} + ${f1(c.model.scatter)},\ 0) = ${f1(t.Es)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.Es)} dB`,
    code: 'src/rf/path.js tracePath()', sources: ['tr38901'], wiki: ['multipath'],
  },
  {
    id: 'Eu', group: 'urban', title: 'Diffracted and scattered paths, added as powers',
    tex: String.raw`E_u = -10\log_{10}\!\left(10^{-E_{dir}/10} + 10^{-E_s/10}\right),\qquad E_{dir} = \max\!\big(L_{d,loc} + \max(E_b, E_{bp}),\ w_E E_{bh}\big),\ w_E = \min(1, L_{d,large}/6)`,
    vars: [[String.raw`E_{dir}`, 'the direct or diffracted path beyond the large-scale terrain: the local relief, then the buildings or the street breakpoint; behind large-scale terrain, the two-edge result', 'dB', (t) => f1(t.Edir)], [String.raw`E_u`, 'urban excess loss', 'dB', (t) => f1(t.Eu)]],
    about: 'Two ways for energy to arrive, summed as powers: the stronger decides, and two equal paths give 3 dB less loss than either. A building that blocks the rooftop path cannot push the loss below the scattering level. (The scattering level is a median; using it as one path narrows the spread of the results, a known limit: docs/propagation-findings.md F2.)',
    num: (t) => String.raw`E_u = -10\log_{10}\!\left(10^{-${f1(t.Edir)}/10} + 10^{-${f1(t.Es)}/10}\right) = ${f1(t.Eu)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.Eu)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG', sources: [], wiki: ['decibel'],
  },
  {
    id: 'Ebp', group: 'urban', title: 'Street-level line of sight: the breakpoint',
    tex: String.raw`E_{bp} = \max\!\Big(w_u\big[18\log_{10} d_{3D} - 9\log_{10}\!\big(d'^{\,2}_{BP} + (h_{BS} - h_{UT})^2\big)\big] - L_d,\ 0\Big),\quad d'_{BP} = \frac{4\,(h_{BS} - 1)(h_{UT} - 1)\,f_c}{c}`,
    vars: [[String.raw`d'_{BP}`, 'breakpoint distance with an effective ground 1 m up (vehicles, people)', 'm', (t) => f0((4 * (Math.min(150, Math.max(10, t.tx.hAg)) - 4) * Math.max(t.rx.h - t.rx.ground - 1, 0.5) * t.f * 1e6) / 299792458)], [String.raw`w_u`, 'how built-up the street is: 1 with a building within 16 m, 0 beyond 36 m', '—', (t) => f2(t.urbanW ?? 0)], [String.raw`E_{bp}`, 'extra loss beyond the breakpoint (0 inside it or in open land)', 'dB', (t) => f1(t.Ebp ?? 0)]],
    about: 'In a street, the ray reflected by the road (effectively 1 m up, on vehicles and people) cancels the direct one beyond d′BP, and the loss grows 40 dB per decade instead of 20: the difference between the two branches of 3GPP TR 38.901’s UMa line-of-sight model. Weighted by how built-up the street is (on open ground the terrain term already has the true ground’s reflection), net of what the terrain term gives. On the direct path it competes with the rooftop diffraction E_b: the larger counts, so more obstruction never means less loss.',
    num: (t) => String.raw`E_{bp} = ${f1(t.Ebp ?? 0)}\ \mathrm{dB}${t.urban ? '' : String.raw`\quad(\text{not built-up})`}`,
    value: (t) => `${f1(t.Ebp ?? 0)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG (uLosBp)', sources: ['tr38901'], wiki: ['propmodel', 'multipath'],
  },
  {
    id: 'umaLocal', group: 'urban', title: 'Local street width and building height (optional, off)',
    tex: String.raw`PL'_{NLOS} = 161.04 - 7.1\log_{10} W + 7.5\log_{10} h - \left(24.37 - 3.7\left(\tfrac{h}{h_{BS}}\right)^{2}\right)\log_{10} h_{BS} + \left(43.42 - 3.1\log_{10} h_{BS}\right)\left(\log_{10} d_{3D} - 3\right) + 20\log_{10} f_c - \left(3.2\,(\log_{10} 17.625)^2 - 4.97\right) - 0.6\,(h_{UT} - 1.5)`,
    vars: [[String.raw`W`, 'street width at the receiver (narrowest wall-to-wall gap, 5–50 m)', 'm', (t) => f0(t.streetW ?? 20)], [String.raw`h`, 'average building height within 100 m (5–50 m)', 'm', (t) => f1(t.bldH ?? 20)]],
    about: 'ITU-R M.2135-1’s urban macro NLoS, of which TR 38.901’s default median is the simplified form at W = h = 20 m, hBS = 25 m (it equals it there). With the receiver’s own street and the area’s roofs it varies by a few dB from place to place. Off in Kyoto: whether it improves predictions there needs drive tests, and a 5 m raster cannot measure 4–6 m streets.',
    num: (t) => String.raw`W = ${f0(t.streetW ?? 20)}\ \mathrm{m},\ h = ${f1(t.bldH ?? 20)}\ \mathrm{m}`,
    value: (t, c) => (c.model.localUma ? `W ${f0(t.streetW ?? 20)} m, h ${f1(t.bldH ?? 20)} m` : 'off by default'),
    code: 'src/rf/physics.js umaNlosOpt() · engine.js FRAG (uLocal)', sources: ['m2135', 'tr38901'], wiki: ['propmodel'],
  },
  // ------------------------------------------------------------ trees and indoors
  {
    id: 'veg', group: 'trees', title: 'Foliage (Weissberger)',
    tex: String.raw`L_{veg} = \begin{cases} 0.45\, f^{0.284}\, d_v & 0 \le d_v < 14\ \mathrm{m}\\ 1.33\, f^{0.284}\, d_v^{0.588} & 14 \le d_v \le 400\ \mathrm{m}\end{cases}`,
    vars: [[String.raw`f`, 'frequency', 'GHz', (t) => f2(t.f / 1000)], [String.raw`d_v`, 'length of the direct ray inside tree crowns', 'm', (t) => f1(t.foliage.depth)], [String.raw`L_{veg}`, 'foliage loss', 'dB', (t) => f1(t.foliage.through ?? t.foliage.L)]],
    about: 'An empirical fit for paths through trees in leaf. It is applied along the direct ray only; the lab’s forest scenario shows that this misses the energy that goes over the canopy.',
    num: (t) => String.raw`L_{veg} = ${t.foliage.depth < 14 ? `0.45\\times${f2(t.f / 1000)}^{0.284}\\times${f1(t.foliage.depth)}` : `1.33\\times${f2(t.f / 1000)}^{0.284}\\times${f1(t.foliage.depth)}^{0.588}`} = ${f1(t.foliage.through ?? t.foliage.L)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.foliage.through ?? t.foliage.L)} dB`,
    code: 'src/rf/physics.js foliage()', sources: ['weiss', 'p833'], wiki: ['weiss'],
  },
  {
    id: 'vegOver', group: 'trees', title: 'Foliage: through the crowns or over them',
    tex: String.raw`E_v = \max\big(L_b(\text{+ canopy tops}) - L_b(\text{terrain + buildings}),\ 0\big),\qquad L_{fol} = -10\log_{10}\!\left(a + b - ab\right),\ a = 10^{-L_{veg}/10},\ b = 10^{-E_v/10}`,
    vars: [[String.raw`E_v`, 'diffraction over the crowns, treated as an opaque obstacle', 'dB', (t) => (t.foliage.over === null ? 'off' : f1(t.foliage.over))], [String.raw`L_{fol}`, 'foliage loss used', 'dB', (t) => f1(t.foliage.L)]],
    about: 'Energy can cross a stand of trees or go over it; the union combines the two, close to the smaller loss (never more than 3 dB below it), and stays 0 dB where there are no trees. This reproduces the saturation of ITU-R P.833 behind and inside deep woodland, and brought the forest scenario within 3–4 dB of the exact solution (it was 9–14 dB too pessimistic).',
    num: (t) => (t.foliage.over === null ? String.raw`\text{off: } L_{fol} = L_{veg} = ${f1(t.foliage.L)}\ \mathrm{dB}` : String.raw`L_{fol} = -10\log_{10}(10^{-${f1(t.foliage.through)}/10} + 10^{-${f1(t.foliage.over)}/10} - \ldots) = ${f1(t.foliage.L)}\ \mathrm{dB}`),
    value: (t) => (t.foliage.over === null ? 'off' : `${f1(t.foliage.L)} dB`),
    code: 'src/rf/path.js tracePath() · engine.js FRAG (uCanopy)', sources: ['p833', 'p526'], wiki: ['weiss', 'knife'],
  },
  {
    id: 'bel', group: 'trees', title: 'Building entry loss',
    tex: String.raw`L_{BEL} = 5 - 10\log_{10}\!\left(p\,10^{-L_{\text{glass}}/10} + (1 - p)\,10^{-L_{\text{concrete}}/10}\right),\quad L_{\text{glass}} = 2 + 0.2 f,\ L_{\text{concrete}} = 5 + 4 f`,
    vars: [[String.raw`p`, 'share of glass: 0.3 standard glass (low loss); high loss: 0.7 IRR glass, L = 23 + 0.3 f (V17; Rel-19 changed it to 25.4 + 0.11 f)', '—'], [String.raw`f`, 'frequency', 'GHz', (t) => f2(t.f / 1000)], [String.raw`L_{BEL}`, 'loss through the outer wall', 'dB', (t) => f1(t.bel)]],
    about: 'A wall of windows and concrete: the energy goes mostly through the glass, so the loss is closer to the glass value.',
    num: (t) => (t.indoor ? String.raw`L_{BEL} = ${f1(t.bel)}\ \mathrm{dB}` : String.raw`\text{outdoors: } L_{BEL} = 0`),
    value: (t) => `${f1(t.bel)} dB`,
    code: 'src/rf/physics.js buildingEntryLoss() (TR 38.901 §7.4.3)', sources: ['tr38901', 'p2109'], wiki: ['penetration'],
  },
  {
    id: 'Lin', group: 'trees', title: 'Indoors: two ways in',
    tex: String.raw`L_{in} = -10\log_{10}\!\left(10^{-(E_{dir} + 0.5\,d_{in})/10} + 10^{-(E_s + 0.5\,\min(d_{wall}, d_{in}))/10}\right) - E_u\qquad(\text{the entry loss } L_{BEL} \text{ apart})`,
    vars: [[String.raw`d_{in}`, 'from the receiver to the outer wall this path crosses (the building is interior at any depth)', 'm', (t) => f1(t.dIn)], [String.raw`d_{wall}`, 'to the nearest exterior wall in any of 8 directions (up to 50 m)', 'm', (t) => f1(t.dWall ?? 0)], [String.raw`L_{in}`, 'what being inside adds beyond the outdoor urban excess (entry loss apart)', 'dB', (t) => f1(t.Lin)]],
    about: 'Inside, walls and furniture cost 0.5 dB per metre from the exterior wall (3GPP TR 38.901 O2I). Each part of the outdoor field enters once: the direct or diffracted field through the wall this path enters, and the scattered street field (the median E_s) through the nearest exterior wall. The two add as powers: near a lit wall the first decides; in a shadowed building, or on the shadow side of a deep one, the second. (Adding E_s on both routes would count the same street field twice, up to 3 dB optimistic.)',
    num: (t) => String.raw`L_{in} = -10\log_{10}\!\left(10^{-(${f1(t.Edir)} + 0.5\times${f1(t.dIn)})/10} + 10^{-(${f1(t.Es)} + 0.5\times${f1(Math.min(t.dWall ?? 0, t.dIn))})/10}\right) - ${f1(t.Eu)} = ${f1(t.Lin)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.Lin)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG (nearCell)', sources: ['tr38901'], wiki: ['indoor'],
  },

  // ------------------------------------------------------------ the budget
  {
    id: 'L', group: 'budget', title: 'Total path loss',
    tex: String.raw`L = L_{bf} + L_{d,large} + E_u + L_{veg} + L_{BEL} + L_{in}\quad(L_{BEL} = L_{in} = 0\ \text{outdoors})`,
    vars: [[String.raw`L`, 'path loss', 'dB', (t) => f1(t.pl)]],
    about: 'Free space plus each mechanism’s excess. The lab compares L − L_bf, the loss beyond free space, with its references.',
    num: (t) => String.raw`L = ${f1(t.fspl)} + ${f1(t.LtLarge)} + ${f1(t.Eu)} + ${f1(t.foliage.L)} + ${f1(t.bel)} + ${f1(t.Lin)} = ${f1(t.pl)}\ \mathrm{dB}`,
    value: (t) => `${f1(t.pl)} dB`,
    code: 'src/rf/path.js tracePath() · engine.js FRAG', sources: ['p526', 'tr38901'], wiki: ['pathloss'],
  },
  {
    id: 'rsrp', group: 'budget', title: 'Received power (RSRP)',
    tex: String.raw`\mathit{RSRP} = \mathit{EIRP}_{RE} - L + a + b\log_{10} d_{3D}`,
    vars: [[String.raw`a, b`, 'drive-test calibration (zero in the lab)', 'dB', (t) => f1(t.cal)], [String.raw`\mathit{RSRP}`, 'reference signal received power', 'dBm', (t) => f1(t.rsrp)]],
    about: 'RSRP is the average power of one reference-signal resource element: what a phone reports as signal strength. About −80 dBm is excellent, −110 dBm poor, below −120 dBm no service.',
    num: (t) => String.raw`\mathit{RSRP} = ${f1(t.antenna.eirp)} - ${f1(t.pl)} + ${f1(t.cal)} = ${f1(t.rsrp)}\ \mathrm{dBm}`,
    value: (t) => `${f1(t.rsrp)} dBm`,
    code: 'src/rf/path.js tracePath()', sources: ['ts36214'], wiki: ['rsrp'],
  },
  // ------------------------------------------------------------ quality
  {
    id: 'noise', group: 'quality', title: 'Thermal noise per resource element',
    tex: String.raw`N = -174 + 10\log_{10}\Delta f + NF`,
    vars: [[String.raw`-174`, 'thermal noise density at 290 K', 'dBm/Hz'], [String.raw`\Delta f`, 'subcarrier spacing', 'Hz', (t, c) => f0(c.band.scs * 1000)], [String.raw`NF`, 'receiver noise figure', 'dB', (t, c) => f0(c.band.nf)], [String.raw`N`, 'noise in one resource element', 'dBm', (t, c) => f1(-174 + 10 * lg(c.band.scs * 1000) + c.band.nf)]],
    about: 'kTB: the floor every receiver hears even with no other transmitter on air.',
    num: (t, c) => String.raw`N = -174 + 10\log_{10}${f0(c.band.scs * 1000)} + ${f0(c.band.nf)} = ${f1(-174 + 10 * lg(c.band.scs * 1000) + c.band.nf)}\ \mathrm{dBm}`,
    value: (t, c) => `${f1(-174 + 10 * lg(c.band.scs * 1000) + c.band.nf)} dBm`,
    code: 'src/rf/physics.js noiseDbm()', sources: [], wiki: ['noise', 'nf'],
  },
  {
    id: 'sinr', group: 'quality', title: 'Signal to interference and noise',
    tex: String.raw`\mathit{SINR} = \frac{S}{\eta\sum_{j\ne s} I_j + N}`,
    vars: [[String.raw`S, I_j`, 'serving and other cells’ received power, as linear mW', 'mW'], [String.raw`\eta`, 'neighbour load: the share of their resource elements carrying data', '—'], [String.raw`\mathit{SINR}`, 'here: one antenna only, so SNR', 'dB', (t, c) => f1(t.rsrp - (-174 + 10 * lg(c.band.scs * 1000) + c.band.nf))]],
    about: 'Interference counts only when neighbours transmit; with one antenna, as in the sandbox, it reduces to the signal-to-noise ratio.',
    num: (t, c) => String.raw`\mathit{SNR} = ${f1(t.rsrp)} - (${f1(-174 + 10 * lg(c.band.scs * 1000) + c.band.nf)}) = ${f1(t.rsrp - (-174 + 10 * lg(c.band.scs * 1000) + c.band.nf))}\ \mathrm{dB}`,
    value: (t, c) => `${f1(t.rsrp - (-174 + 10 * lg(c.band.scs * 1000) + c.band.nf))} dB`,
    code: 'src/rf/display.js simSinr()', sources: ['tr36942'], wiki: ['sinr'],
  },
  {
    id: 'shannon', group: 'quality', title: 'Spectral efficiency (attenuated Shannon)',
    tex: String.raw`\mathit{SE} = \begin{cases} 0 & \mathit{SINR} < \mathit{SINR}_{\min}\\ \min\!\big(\alpha\log_2(1 + \mathit{SINR}),\ \mathit{SE}_{\max}\big) & \text{otherwise}\end{cases}`,
    vars: [[String.raw`\alpha`, 'implementation loss factor', '—', () => '0.75'], [String.raw`\mathit{SINR}_{\min}`, 'lowest usable SINR', 'dB', () => '−6'], [String.raw`\mathit{SE}_{\max}`, 'ceiling of 256QAM at code rate 948/1024', 'bit/s/Hz', () => '7.41'], [String.raw`\mathit{SE}`, 'bits per second per hertz per layer', 'bit/s/Hz', (t, c) => f2(seOf(t, c))]],
    about: 'Shannon’s capacity scaled by α for real coding and channel estimation, capped at the highest modulation. The form is TR 36.942’s; the values are this model’s choice for a modern receiver (TR 36.942’s own downlink baseline is α = 0.6, −10 dB, 4.4 bit/s/Hz).',
    num: (t, c) => String.raw`\mathit{SE} = \min(0.75\log_2(1 + 10^{${f1(t.rsrp - (-174 + 10 * lg(c.band.scs * 1000) + c.band.nf))}/10}),\ 7.41) = ${f2(seOf(t, c))}`,
    value: (t, c) => `${f2(seOf(t, c))} bit/s/Hz`,
    code: 'src/rf/physics.js shannon() · display.js', sources: ['tr36942', 'ts36213'], wiki: ['shannon', 'se'],
  },
];
function seOf(t, c) {
  const s = t.rsrp - (-174 + 10 * lg(c.band.scs * 1000) + c.band.nf);
  return s < -6 ? 0 : Math.min(0.75 * Math.log2(1 + 10 ** (s / 10)), 7.41);
}

// a link list for an equation
export function linksHtml(eq, esc) {
  const a = (l, cls = '') => `<a href="${l.url}" target="_blank" rel="noopener"${cls ? ` class="${cls}"` : ''}>${esc(l.label)}</a>`;
  const src = eq.sources.map((k) => a(SRC[k])), wiki = eq.wiki.map((k) => a(WIKI[k]));
  return `<div class="eq-src">${src.length ? `<span>Source: ${src.join(', ')}</span>` : ''}${wiki.length ? `<span>Explained: ${wiki.join(', ')}</span>` : ''}<span>Code: <code>${esc(eq.code)}</code></span></div>`;
}
