// "How the simulation works": a full-screen article that walks through every step of the coverage simulation,
// with figures computed from the same functions the simulation uses (src/rf/physics.js), and, when a run is on
// screen, from that run (the clicked path, the site, the band). Opened from the network panel.

import * as P from '../rf/physics.js';
import { BANDS, MODEL, UPLINK, TDD, VARIABILITY } from '../rf/engine.js';
import { TRAFFIC } from '../rf/traffic.js';
import { lineChart, profileChart, waterfall, svg, esc, fmt, ticks } from './charts.js';
import { candidatesAt, tracePath } from '../rf/path.js';
import { SIM, MODES, probeValues } from '../rf/display.js';
import { ICON } from './icons.js';

let el = null, ctx = null;
export function methodOpen() { return !!el && !el.hidden; }
export function closeMethod() { if (el) el.hidden = true; }

const lg = Math.log10;
const range = (a, b, n) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
const logRange = (a, b, n) => range(lg(a), lg(b), n).map((v) => 10 ** v);
const km = (d) => (d >= 1000 ? `${(d / 1000).toFixed(d >= 10000 ? 0 : 1)} km` : `${Math.round(d)} m`);
const f1 = (v) => fmt(v, 1);
const eq = (html, n = '') => `<div class="mt-eq"><div>${html}</div>${n ? `<span>${n}</span>` : ''}</div>`;
const fig = (id, caption, cls = '') => `<figure class="mt-fig viz ${cls}"><div class="mt-figbody" id="${id}"></div><figcaption>${caption}</figcaption></figure>`;
// four bands for comparison charts (slots 1-4 of the validated palette)
const CMP = [['b28', 1], ['b1', 2], ['n78', 3], ['n79', 4]];

const SECTIONS = [
  ['overview', 'Overview'], ['spot', 'Your spot, step by step'], ['data', 'The data'], ['antennas', 'Antennas'], ['budget', 'Link budget'], ['free', 'Free space'],
  ['fresnel', 'Fresnel zones'], ['knife', 'Knife-edge diffraction'], ['bullington', 'Many obstacles'], ['earth', 'The curved Earth'],
  ['city', 'Buildings and streets'], ['trees', 'Trees'], ['indoor', 'Indoors'], ['grid', 'Every 10 m, on the GPU'],
  ['quality', 'Interference and quality'], ['speed', 'Speed'], ['uplink', 'Uplink'], ['reliability', 'Reliability'],
  ['traffic', 'Traffic and load'], ['validation', 'Validation'], ['limits', 'What it cannot know'], ['glossary', 'Glossary'], ['sources', 'Sources'],
];

export function openMethod(context = {}) {
  ctx = context;
  if (!el) {
    el = document.createElement('div');
    el.id = 'method';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'How the simulation works');
    document.body.appendChild(el);
  }
  el.innerHTML = article();
  el.hidden = false;
  el.querySelector('.mt-x').onclick = closeMethod;
  el.querySelectorAll('.mt-toc a').forEach((a) => (a.onclick = (e) => { e.preventDefault(); el.querySelector(`#mt-${a.dataset.s}`).scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  draw();
  // in-text links to other sections, map modes, picking a spot, the self-check
  el.querySelectorAll('a[data-s]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); el.querySelector(`#mt-${a.dataset.s}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
  el.querySelectorAll('[data-show-mode]').forEach((b) => (b.onclick = () => { closeMethod(); ctx.setMode?.(+b.dataset.showMode); }));
  el.querySelector('.mt-pick')?.addEventListener('click', () => { closeMethod(); ctx.pickSpot?.(); });
  el.querySelector('.mt-check')?.addEventListener('click', (e) => { e.target.disabled = true; e.target.textContent = 'Checking…'; setTimeout(() => { runCheck(el.querySelector('#mt-f-check')); e.target.textContent = 'Check again'; e.target.disabled = false; }, 30); });
  // the table of contents follows the reading position
  const scroller = el.querySelector('.mt-scroll'), links = [...el.querySelectorAll('.mt-toc a')];
  scroller.onscroll = () => {
    let cur = SECTIONS[0][0];
    for (const [id] of SECTIONS) { const s = el.querySelector(`#mt-${id}`); if (s && s.getBoundingClientRect().top < 140) cur = id; }
    links.forEach((a) => a.classList.toggle('on', a.dataset.s === cur));
  };
  scroller.onscroll();
  el.querySelector('.mt-x').focus();
  if (ctx.section) el.querySelector(`#mt-${ctx.section}`)?.scrollIntoView({ block: 'start' });
}

// ---------------------------------------------------------------- the text
function article() {
  const cov = ctx.cov, run = cov?.state === 'done' ? cov.params : null;
  const band = BANDS[run?.band || 'b1'];
  const fG = band.f / 1000;
  const t = ctx.path;
  const belLow = P.buildingEntryLoss(fG, 'low'), belHigh = P.buildingEntryLoss(fG, 'high');
  return `
  <div class="mt-bar"><div class="sh-kicker">How the simulation works<span lang="ja">電波伝搬シミュレーション</span></div><button class="x mt-x" aria-label="Close" data-tip="Close" data-key="Esc">${ICON.close}</button></div>
  <div class="mt-scroll"><div class="mt-layout">
    <nav class="mt-toc">${SECTIONS.map(([id, name]) => `<a href="#mt-${id}" data-s="${id}">${name}</a>`).join('')}</nav>
    <article class="mt-article">
    <section id="mt-overview">
      <h1>From cell reports to a signal map</h1>
      <p class="mt-lede">The coverage map is a radio-propagation computation: for every 10 m cell of the map and every antenna that can reach it, the power that arrives is worked out from the antenna's transmit power and direction, the distance, and everything between them: the shape of the ground, each surveyed building, the tree crowns. This page goes through each step with the formulas the code uses and the standards they come from. The figures are computed by the same functions as the map${run ? `, here for ${esc(band.label)}` : ''}.</p>
      ${fig('mt-f-pipeline', 'The pipeline. The first step happens once, when the data is built; the rest runs in your browser, on the GPU, in a few seconds per operator and band.')}
      <p>The quantity everything is built on is <b>RSRP</b>, reference signal received power: the power of one resource element (one 15 kHz subcarrier for one OFDM symbol) of the cell's reference signal, as a phone measures it to choose its cell (3GPP TS 36.214). In decibels:</p>
      ${eq('RSRP = P<sub>RE</sub> + G<sub>max</sub> + A(φ, θ) − L<sub>fs</sub> − L<sub>terrain</sub> − L<sub>urban</sub> − L<sub>trees</sub> − L<sub>indoor</sub>', 'dBm')}
      <p>Transmit power per resource element plus antenna gain, minus the losses along the way. Each term has a section below.</p>
    </section>
    ${spotSection()}

    <section id="mt-data">
      <h2>The data: where the antennas are</h2>
      <p>Japan publishes no list of mast positions. The masts here are reconstructed from <b>OpenCelliD</b>, a crowd-sourced database: phones with a measuring app report the cells they are connected to, with their own GPS position. A cell's position in the database is the <b>average of those reports</b>: the middle of the area the cell serves, not the mast. Each LTE cell is identified by its ECI, a 28-bit number:</p>
      ${eq('ECI = 256 · eNodeB&nbsp;ID + local cell ID', '(TS 36.300)')}
      <p>Cells of one eNodeB (one base station) are not always one mast: Japanese operators feed antennas in several places from one base station (remote radio heads), and run separate base stations per band on one mast. The numbering of the local cell IDs, checked against how tightly the cell centres cluster, gives each operator's scheme: docomo counts carrier × 16 + sector, au and SoftBank step by 10 and 50 per carrier, Rakuten's eNodeBs serve up to four masts with three IDs each. Cells pointing the same way are merged into one antenna; antennas of different base stations within 120 m into one mast; the antenna's direction (azimuth) points from the mast to its cells' centre.</p>
      ${fig('mt-f-site', 'A reconstructed site: measured cell centres (dots, by antenna) around the mast (square); each line is one antenna\'s azimuth. The mast sits where the antennas\' directions are most consistent.')}
      ${fig('mt-f-build', 'How the inputs are built. The scripts run once (scripts/fetch-*.mjs); the browser loads their results and computes everything else.')}
      <div class="mt-tablewrap"><table class="mt-table"><thead><tr><th>Operator</th><th>Local cell ID</th><th>Read as</th></tr></thead><tbody>
        <tr><td>docomo</td><td>carrier × 16 + sector</td><td>same low hex digit = same direction; sectors 0–2 and 3–5 on two masts</td></tr>
        <tr><td>au (KDDI)</td><td>+10 per carrier</td><td>ID mod 10 = direction</td></tr>
        <tr><td>SoftBank</td><td>+50 per carrier</td><td>ID mod 50 = direction</td></tr>
        <tr><td>Rakuten</td><td>1–3, 4–6, 7–9, 10–12</td><td>one mast per triplet, up to four masts per eNodeB</td></tr></tbody></table></div>
      <p>What the data does not hold: frequencies, heights, tilts, powers. They are estimated (next section) or assumed per band, and the simulation lets you pick the band: every mast of the operator is assumed to carry it.</p>
    </section>

    <section id="mt-antennas">
      <h2>Antennas: where the power goes</h2>
      <p>A sector antenna concentrates its power in one direction. The pattern used is the one 3GPP uses for system simulation (TR 36.814 Table A.2.1.1-2): horizontal and vertical cuts with a parabolic main lobe, combined and limited by the front-to-back ratio A<sub>m</sub>:</p>
      ${eq('A<sub>H</sub>(φ) = −min[12 (φ / φ<sub>3dB</sub>)², A<sub>m</sub>]<br>A<sub>V</sub>(θ) = −min[12 ((θ − θ<sub>tilt</sub>) / θ<sub>3dB</sub>)², SLA<sub>V</sub>]<br>A = −min[−(A<sub>H</sub> + A<sub>V</sub>), A<sub>m</sub>]', 'dB')}
      <p>A real panel has φ<sub>3dB</sub> ≈ 65°. Here the azimuth is an estimate (±~25°) and the tilt a rule, so the pattern used is the one you would expect <i>on average</i> under that uncertainty: ${MODEL.bwH}° wide, the vertical beam ${MODEL.bwVScale}× the panel's, side lobes at −${MODEL.slaV} dB, front-to-back ${MODEL.ftb} dB. That softer pattern is what best reproduces where each cell was measured (§ Validation).</p>
      <div class="mt-two">${fig('mt-f-polar', 'Horizontal pattern: a real 65° panel and the pattern used here (dB relative to the peak, rings every 10 dB).')}${fig('mt-f-vert', `Vertical pattern of ${esc(band.label)} (${band.bwV}° panel), tilted as an example sector.`)}</div>
      <p><b>Height:</b> antennas are put on the tallest surveyed roof within 45 m of the mast + ${MODEL.hRoof} m, between ${MODEL.hMin} and ${MODEL.hMax} m above ground (central Kyoto limits buildings to 31 m); where there is no roof of 6 m, a ${MODEL.hTower} m tower. <b>Tilt:</b> the beam is aimed so that its upper half-power edge reaches the cell edge, taken as ${MODEL.edge} × the distance to the next mast:</p>
      ${eq('θ<sub>tilt</sub> = atan((h − 1.5) / r<sub>edge</sub>) + ' + MODEL.tiltBeam + ' · θ<sub>3dB</sub>', '(at most 14°)')}
      ${fig('mt-f-tilt', 'Downtilt: the beam centre meets the ground well inside the cell, the upper edge reaches the cell edge.')}
    </section>

    <section id="mt-budget">
      <h2>Link budget: power per resource element</h2>
      <p>An LTE base station spreads its power over all subcarriers of the carrier. A 20 MHz carrier has 100 resource blocks of 12 subcarriers, 1,200 in all; at 46 dBm (40 W), each gets 46 − 10 log<sub>10</sub>(1,200) = 15.2 dBm. A 5G carrier at 3.7 GHz, 100 MHz with 30 kHz subcarriers, has 3,276; at 200 W (53 dBm), 17.8 dBm each, and its synchronisation beams are formed by a 64-element array (~24 dBi). One dB is lost in feeders.</p>
      <div class="mt-tablewrap"><table class="mt-table"><thead><tr><th>Band</th><th>MHz</th><th>Carrier</th><th>P<sub>RE</sub></th><th>Gain</th><th>Vertical beam</th><th>Reach</th><th>Noise figure</th></tr></thead>
      <tbody>${Object.values(BANDS).map((b) => `<tr${b === band ? ' class="on"' : ''}><td>${esc(b.label)}</td><td>${b.f}</td><td>${b.bw} MHz${b.tdd ? ' TDD' : ''}</td><td>${(b.pRE - 1).toFixed(1)} dBm</td><td>${b.gain} dBi</td><td>${b.bwV}°</td><td>${km(b.radius)}</td><td>${b.nf} dB</td></tr>`).join('')}</tbody></table></div>
      <p>P<sub>RE</sub> after the feeder loss. "Reach" limits how far each antenna is computed (beyond it the signal is far below the noise). The noise figure is the phone's.</p>
    </section>

    <section id="mt-free">
      <h2>Free space: the inverse-square law</h2>
      <p>Between two isotropic antennas in empty space, the power density falls with the square of the distance, and the receiving antenna's effective area shrinks with the square of the wavelength. Together (ITU-R P.525):</p>
      ${eq('L<sub>fs</sub> = 20 log<sub>10</sub> d + 20 log<sub>10</sub> f − 27.55', 'dB, d in m, f in MHz')}
      <p>Every tenfold distance adds 20 dB, every doubled frequency 6 dB. That is why higher bands reach less from the same mast, before any obstacle.</p>
      ${fig('mt-f-fspl', 'Free-space loss over distance for four bands. Hover to read values.')}
    </section>

    <section id="mt-fresnel">
      <h2>Fresnel zones: how much room a ray needs</h2>
      <p>A radio "ray" is not a line. Energy reaches the receiver along all paths whose length differs from the direct one by less than half a wavelength: they lie inside the <b>first Fresnel ellipsoid</b> around the direct line (ITU-R P.526-16 §2.1). Its radius at distances d<sub>1</sub> and d<sub>2</sub> from the two ends:</p>
      ${eq('R<sub>1</sub> = √(λ d<sub>1</sub> d<sub>2</sub> / (d<sub>1</sub> + d<sub>2</sub>))', '(P.526 eq. 2)')}
      <p>A path counts as line of sight when nothing enters this ellipsoid. At 2.1 GHz over 1 km, its radius at the middle is ${f1(P.fresnelRadius(500, 500, P.lambda(2140)))} m (so ${f1(2 * P.fresnelRadius(500, 500, P.lambda(2140)))} m across): a roof well below the line between antenna and receiver can still reach into it.</p>
      ${fig('mt-f-fresnel', 'The first Fresnel zone between an antenna and a receiver. Drag the sliders.')}
      <div class="mt-controls"><label>Frequency <input type="range" id="mt-fz-f" min="700" max="4600" step="10" value="${band.f}"><output id="mt-fz-fo"></output></label><label>Distance <input type="range" id="mt-fz-d" min="100" max="5000" step="50" value="1000"><output id="mt-fz-do"></output></label></div>
    </section>

    <section id="mt-knife">
      <h2>Knife-edge diffraction: bending around an edge</h2>
      <p>Behind an obstacle the field does not drop to zero: the edge re-radiates (Huygens), and the shadow fills in. For a thin edge h metres above the direct line, everything depends on one number, the diffraction parameter ν, and the loss J(ν) follows from the Fresnel integrals; P.526 gives an approximation accurate to a fraction of a dB:</p>
      ${eq('ν = h √( (2/λ) (1/d<sub>1</sub> + 1/d<sub>2</sub>) )<br>J(ν) = 6.9 + 20 log<sub>10</sub>( √((ν − 0.1)² + 1) + ν − 0.1 ), &nbsp;ν > −0.78', '(eq. 26, 31)')}
      <p>At ν = −0.78 (the edge 0.55 R<sub>1</sub> <i>below</i> the line) the loss starts; at grazing (ν = 0) it is already 6 dB, half the field; deep in shadow it grows by about 6 dB per doubling of ν.</p>
      <div class="mt-two">${fig('mt-f-knife', 'One edge between antenna and receiver. Move it with the slider.')}${fig('mt-f-jnu', 'The knife-edge loss J(ν).')}</div>
      <div class="mt-controls"><label>Edge height above the line <input type="range" id="mt-ke-h" min="-15" max="30" step="0.5" value="4"><output id="mt-ke-ho"></output></label></div>
    </section>

    <section id="mt-bullington">
      <h2>Many obstacles: the Bullington construction</h2>
      <p>A real profile has many edges: hills, then roofs. Adding up their knife-edge losses overestimates; picking the worst one underestimates. The method ITU-R recommends for an automatic calculation over any profile (P.526-16 §4.5.1) replaces all of them by one equivalent edge: draw the line from each terminal to the highest point it can see (its horizon), and put a knife edge where the two lines meet, the <b>Bullington point</b>. If the direct line clears every point, the point with the largest ν is used instead. Then a correction tapers the transition from line of sight to trans-horizon:</p>
      ${eq('L<sub>b</sub> = L<sub>uc</sub> + [1 − exp(−L<sub>uc</sub> / 6)] · (10 + 0.02 d)', 'dB, d in km (eq. 57)')}
      <p>L<sub>uc</sub> = J(ν) of the Bullington point. The correction adds up to 10 dB once the path is well obstructed: the single equivalent edge would otherwise be too optimistic for real, rounded or multiple obstacles. Below, the construction on ${t ? 'the path you clicked' : 'an example path'}:</p>
      ${fig('mt-f-bull', t ? 'The path from the serving antenna to the spot you clicked: ground, surveyed buildings, the first Fresnel zone and the Bullington construction over terrain + buildings.' : 'Click a spot on the map after a simulation to see its real profile here.')}
      <div id="mt-bull-num" class="mt-num"></div>
      <p>The simulation runs this twice per path: over the bare terrain (giving L<sub>terrain</sub>) and over terrain plus buildings (giving what the buildings add, next sections). The profile is sampled every 5 m near the receiver, every 20 m farther out over a grid that keeps the tallest roof of each 20 m cell.</p>
    </section>

    <section id="mt-earth">
      <h2>The curved Earth</h2>
      <p>Radio waves bend slightly downwards in the atmosphere, which is handled by an effective Earth radius k = 4/3 times the real one (a<sub>e</sub> = 8,495 km, the median atmosphere). Between the ends of a path the ground then rises by d<sub>1</sub> d<sub>2</sub> / (2 a<sub>e</sub>): 0.4 m at the middle of a 5 km path, 1.5 m at 10 km. That bulge is added to every profile point.</p>
      <p>The complete method (P.526-16 §4.5.2) also fits a smooth curved surface to the profile and computes the diffraction of a smooth spherical Earth (§3.2) for the terminals' heights above it. Where that is larger than the Bullington loss of the smooth surface, the difference is added:</p>
      ${eq('L<sub>terrain</sub> = L<sub>ba</sub> + max(L<sub>sph</sub> − L<sub>bs</sub>, 0)', '(eq. 66)')}
      <p>For a phone 1.5 m above ground it matters only kilometres away, where the ground itself starts to fill the Fresnel zone near the phone.</p>
      ${fig('mt-f-sph', 'Spherical-Earth diffraction loss over smooth ground, antenna 25 m, phone 1.5 m.')}
      ${ctx.path ? fig('mt-f-smooth', 'The bare terrain of the path you clicked, with the smooth surface the method fits to it (heights at the ends lowered by the highest obstruction, eq. 58-63). The spherical-Earth loss is computed for the terminals\' heights above that surface.') : ''}
    </section>

    <section id="mt-city">
      <h2>Buildings and streets</h2>
      <p>The buildings are PLATEAU, the national 3D city model: 416,709 surveyed buildings in and around the map area with their measured heights, rasterised on a 5 m grid. Running the Bullington method over terrain + buildings gives the diffraction over the roofs, and the difference to the bare terrain is what the buildings add, E<sub>b</sub>.</p>
      <p>Diffraction alone would put a street behind a building row in deep shadow. In a city, energy also arrives by reflection off facades and scattering, which a profile in one vertical plane cannot contain. Its level is taken from the 3GPP urban macro model (TR 38.901 Table 7.4.1-1), a fit to measurements in many cities, as an excess over free space:</p>
      ${eq("PL<sub>NLoS</sub> = max(PL<sub>LoS</sub>, 13.54 + 39.08 log<sub>10</sub> d<sub>3D</sub> + 20 log<sub>10</sub> f<sub>c</sub> − 0.6 (h<sub>UT</sub> − 1.5))<br>E<sub>s</sub> = PL<sub>NLoS</sub> − L<sub>fs</sub> + c", 'f<sub>c</sub> in GHz')}
      <p>with c = ${fmt(MODEL.scatter)} dB (the standard's median; the validation cannot tell −6 to +3 dB apart). The two ways to the street add as powers:</p>
      ${eq('L<sub>urban</sub> = −10 log<sub>10</sub>(10<sup>−E<sub>b</sub>/10</sup> + 10<sup>−E<sub>s</sub>/10</sup>)')}
      <p>So in the open the buildings cost nothing, at a shadowing roof edge the diffraction rules, and deep in a street canyon the scattered energy sets a floor. Terrain shadows are not relieved this way: hills do not reflect much back into a valley.</p>
      ${fig('mt-f-street', 'A street seen across. A profile in one vertical plane captures the diffraction over the roof edges; the energy reflected and scattered by facades comes from every direction and is taken from the 3GPP model instead.')}
      <div class="mt-two">${fig('mt-f-es', 'The scattering floor E<sub>s</sub>: the urban macro NLoS loss above free space.')}${fig('mt-f-comb', 'How the two combine: the urban loss for a building diffraction E<sub>b</sub>, with E<sub>s</sub> at 20 and 30 dB.')}</div>
      <div class="mt-cta"><button class="btn" data-show-mode="12">Show what limits the signal on the map</button></div>
    </section>

    <section id="mt-trees">
      <h2>Trees</h2>
      <p>Where the direct ray passes through tree crowns (the map's 276,163 trees, crowns from 30% of the tree's height to its top, above any roof), Weissberger's model gives the loss for the depth of foliage d:</p>
      ${eq('L = 0.45 f<sup>0.284</sup> d &nbsp;(d < 14 m)<br>L = 1.33 f<sup>0.284</sup> d<sup>0.588</sup> &nbsp;(14 m ≤ d ≤ 400 m)', 'f in GHz, d in m')}
      ${fig('mt-f-trees', 'Foliage loss over the depth of crowns crossed.')}
    </section>

    <section id="mt-indoor">
      <h2>Indoors</h2>
      <p>Where a building stands, the receiver is inside it, on the ground floor. Its own building is not an obstacle to diffract over: the signal goes through the outer wall. 3GPP TR 38.901 §7.4.3 gives the loss of materials and two building types: <b>traditional</b> (30% plain glass, 70% concrete) and <b>modern</b> (70% coated, infrared-reflecting glass, 30% concrete), plus 0.5 dB per metre inside:</p>
      ${eq('L<sub>BEL</sub> = 5 − 10 log<sub>10</sub>(Σ<sub>i</sub> p<sub>i</sub> 10<sup>−L<sub>i</sub>/10</sup>)<br>L<sub>glass</sub> = 2 + 0.2 f, &nbsp;L<sub>IRR</sub> = 23 + 0.3 f, &nbsp;L<sub>concrete</sub> = 5 + 4 f', 'f in GHz')}
      <p>At ${esc(band.label)}: ${f1(belLow)} dB traditional, ${f1(belHigh)} dB modern. Modern glass blocks almost everything, so the signal comes through the concrete.</p>
      ${fig('mt-f-bel', 'Building entry loss over frequency.')}
    </section>

    <section id="mt-grid">
      <h2>Every 10 m, on the GPU</h2>
      <p><b>One operator at a time.</b> Each operator has its own frequencies and its own masts, so a phone of one network never hears another's cells as interference: a run is one operator on one band, and the map shows nothing else (the caption at the top says which). The path panel compares the operators at a clicked spot instead, each traced for that spot alone.</p>
      <p><b>Only what you look at.</b> The map is 14.6 × 12.2 km: 1,460 × 1,220 cells in 208 tiles of 96 × 96. A run computes the tiles under the camera's view first (with a margin), and more as you move; the whole map only on request, or for the traffic model, whose loads need every antenna's whole area. Finished runs stay in a cache, so going back to an operator or band shows it again without computing.</p>
      <p><b>Each cell</b> is a pixel of a WebGL2 fragment shader that loops over the antennas that can reach it. For each 400 m square of the map the candidates are: the 40 nearest; then, up to ${96}, those with the best free-space signal anywhere in the square (the antenna pattern relaxed by the square's width); and every lone cell within 2.5 km (modelled as weak omni antennas, they rank low on paper but win where the strong ones are blocked). For each it computes the free-space bound first; antennas 30 dB below the best so far only add their bound − 25 dB to the interference. The others get the full path: the profile from the cell to the antenna (up to 512 samples), the terrain and building Bullington losses, the smooth-Earth term, the scattering floor, foliage, indoor loss. The pixel keeps the best and second-best cell, the total power of all cells (also weighted by load), how many others come within 6 and 3 dB, and the best cell's terrain, urban and foliage losses. Tiles are drawn a few per frame and read back to the CPU without stalling. On a laptop GPU (Radeon 780M) a view takes about 0.5–0.7 s, the whole map about 3 s.</p>
      ${fig('mt-f-gpu', 'The run on screen, in 10 m cells (signal classes) and the tiles they are computed in: only those that have been in view (the rest are computed when you look there, or with Compute the whole map). For the spot you clicked, the antennas its cell considered.')}
      ${ctx.path ? fig('mt-f-samp', 'Where the profile of your path is sampled: every 5 m on the fine grid near the receiver, where streets and facades decide; growing to 20 m on the coarse grid (the tallest roof of each 20 m cell) farther out.') : ''}
      <p>The same computation exists on the CPU for single paths (the link budget readout and the figures here). The validation section checks the two against each other on the run you have on screen.</p>
    </section>

    <section id="mt-quality">
      <h2>Interference and quality</h2>
      <p>All cells of an operator on a band share the same frequencies, so every other cell's power is interference. How much depends on how busy each is: an idle cell sends only reference signals. With ρ<sub>k</sub> the load of cell k and N the noise in one resource element (−174 dBm/Hz + 10 log<sub>10</sub>(15 kHz) + the phone's noise figure):</p>
      ${eq('SINR = S<sub>best</sub> / (Σ<sub>k ≠ best</sub> ρ<sub>k</sub> S<sub>k</sub> + N)')}
      <p><b>RSRQ</b>, what the phone reports as quality (TS 36.214), divides RSRP by the total power in a resource block on the reference-signal symbols, RSSI. With two-port reference signals a resource block there has 4 reference and 8 data resource elements, the data ones busy with the load:</p>
      ${eq('RSRQ = S / (S (4 + 8 ρ<sub>s</sub>) + Σ<sub>k</sub> S<sub>k</sub> (4 + 8 ρ<sub>k</sub>) + 12 N)', 'from −6 dB (idle, alone) to −10.8 dB (full load)')}
      ${fig('mt-f-rb', 'One resource block on a reference-signal symbol: what RSRP measures (one reference element) and what RSSI adds up (all twelve).')}
      <p>The SINR decides the modulation and coding the scheduler can use. The CQI table (TS 36.213 Table 7.2.3-1) lists 15 steps from QPSK at code rate 0.08 to 64QAM at 0.93; the SINR each needs for 10% block errors depends on the receiver, and typical link-level values are used here.</p>
      ${fig('mt-f-se', 'Spectral efficiency over SINR: Shannon\'s bound, the bound used here (0.75 × Shannon up to 256QAM, zero below −6 dB) and the CQI steps.')}
      <div class="mt-cta"><button class="btn" data-show-mode="2">SINR on the map</button><button class="btn" data-show-mode="8">RSRQ</button><button class="btn" data-show-mode="9">Modulation</button><button class="btn" data-show-mode="10">Overlap</button></div>
    </section>

    <section id="mt-speed">
      <h2>Speed</h2>
      ${eq('R = B · η(SINR) · m · 0.72 · δ<sub>TDD</sub> · (1 − ρ<sub>s</sub>)', 'bit/s')}
      <p>B the carrier bandwidth; η the spectral efficiency above; m the MIMO layers (2 for LTE, 4 for 5G above 12 dB SINR, else 1); 0.72 for control channels, reference signals and guard bands; δ<sub>TDD</sub> = ${TDD.dl} on TDD bands (the downlink's share of the frame); 1 − ρ<sub>s</sub> the share of the carrier the cell's other users leave (with processor sharing, a user gets on average the capacity times 1 − load).</p>
      ${fig('mt-f-speed', 'Downlink speed over SINR, empty cell: LTE 20 MHz 2×2 and 5G 100 MHz 4×4 TDD.')}
    </section>

    <section id="mt-uplink">
      <h2>Uplink</h2>
      <p>The phone transmits at most ${UPLINK.ue} dBm (power class 3). Path loss and antenna gain are the same in both directions, so the power reaching the base station is P<sub>UE</sub> + RSRP − P<sub>RE</sub>. Its noise: −174 dBm/Hz + noise figure ${UPLINK.nf} dB + the interference rise from other cells' phones, 10 log<sub>10</sub>(1 + 4 ρ̄). A phone short of power gains from more bandwidth, so the scheduler grants as much as keeps the SNR above −10 dB:</p>
      ${eq('B<sub>UL</sub> = min(0.9 B, S<sub>0</sub> / 0.1)<br>R = B<sub>UL</sub> · min(0.6 log<sub>2</sub>(1 + S<sub>0</sub>/B<sub>UL</sub>), 4.87) · 0.86 · δ<sub>UL</sub> · (1 − ρ<sub>s</sub>)', 'S<sub>0</sub>: SNR × Hz')}
      ${fig('mt-f-ul', 'Uplink speed over RSRP, empty cell: LTE 2.1 GHz 20 MHz and 5G 3.7 GHz 100 MHz TDD.')}
    </section>

    <section id="mt-reliability">
      <h2>Reliability</h2>
      <p>The simulated RSRP is a median. Around it the real value varies: obstacles too small for a 5 m grid, vehicles, foliage in season, and the error of the estimated antennas. That spread is log-normal: Gaussian in dB with σ = ${VARIABILITY.out} dB outdoors (3GPP's urban macro shadowing is 6 dB; the rest is model error), indoors combined with the spread of the entry loss (${VARIABILITY.bel.low} / ${VARIABILITY.bel.high} dB). After a drive-test calibration, σ is the measured error. The chance of a usable signal (≥ ${VARIABILITY.threshold} dBm) from the best or the second cell, whose shadowing is correlated by ρ = ${VARIABILITY.correlation} (fully on one mast):</p>
      ${eq('P = 1 − E<sub>Z</sub>[ (1 − p<sub>1</sub>(Z)) (1 − p<sub>2</sub>(Z)) ]<br>p<sub>i</sub>(Z) = Φ( (r<sub>i</sub> + σ√ρ Z − T) / (σ √(1 − ρ)) )', 'Z ~ N(0, 1), 5-point Gauss–Hermite')}
      <div class="mt-two">${fig('mt-f-pdf', 'The spread around a median 6 dB above the threshold: the shaded part is the chance of falling below.')}${fig('mt-f-rel', 'Reliability over the margin (median − threshold): one cell, and two equal cells.')}</div>
      <div class="mt-controls"><label>Margin <input type="range" id="mt-rel-m" min="-15" max="25" step="0.5" value="6"><output id="mt-rel-mo"></output></label></div>
    </section>

    <section id="mt-traffic">
      <h2>Traffic and load</h2>
      <p>How busy a cell is follows where people are. PLATEAU gives each building's use and floor area; per 50 m: homes, business, schools and hospitals, industry. People present = floor area × a density (1 resident per ${(1 / TRAFFIC.density[0]).toFixed(0)} m² of home, which gives Kyoto's population; the others so that the daytime population is ~1.1 × the night's, Kyoto's ratio) × the share present at that hour. Each person moves data by a weekday curve that peaks at lunch and late in the evening.</p>
      ${fig('mt-f-hours', 'Share of each kind of building occupied, and mobile data per person, by hour (weekday).')}
      <p>A first pass shows which antenna serves each cell; each antenna sums the traffic in its area, each cell weighted by 1 / spectral efficiency (an edge user needs more resource blocks per megabit). The load is relative, since absolute traffic and the operators' spectrum per site are unknown: the median antenna is ${Math.round(TRAFFIC.peak * 100)}% busy at its own busiest hour, and busier antennas more, growing with the square root of their peak traffic (operators add capacity where traffic is):</p>
      ${eq('ρ<sub>j</sub>(h) = ' + TRAFFIC.peak + ' · (x<sub>j</sub>(h) / x<sub>j,peak</sub>) · (x<sub>j,peak</sub> / median)<sup>' + TRAFFIC.spread + '</sup>', `between ${TRAFFIC.floor} and 1`)}
      <p>A second pass then computes the interference again with every cell weighted by its own load.</p>
    </section>

    <section id="mt-validation">
      <h2>Validation</h2>
      <p>There are no signal-strength readings in the data, so absolute levels cannot be checked without a drive test (import one in the panel; it fits a correction a + b log<sub>10</sub> d by least squares, cross-validated). What can be checked is geometry: a measured cell centre is where that cell was serving phones, so the simulated dominant site around it (±40 m) should be that cell's own mast. The plain guess to beat is "the nearest mast serves".</p>
      ${fig('mt-f-valid', 'Share of measured cell centres where the simulated dominant site is the cell\'s own mast, 2.1 GHz, against the nearest-mast guess.')}
      <h3>Check it yourself: the map against the formulas</h3>
      <p>Every number on the map comes from the GPU shader; the figures on this page and the radio path panel come from the CPU, with the same formulas written once more in JavaScript (src/rf/physics.js, src/rf/path.js). If the two were not the same computation, they would disagree. This picks 80 random cells of the run on screen, traces each again on the CPU, and replays the GPU's choice of the best server:</p>
      <div class="mt-cta"><button class="btn primary mt-check">Check 80 random cells</button></div>
      ${fig('mt-f-check', 'Difference between the CPU trace and the GPU value per cell (dB).')}
      <p>The test is not independent (the masts were placed from the same measurements), so it shows that the propagation is consistent with the network's geometry, not that its dBm are right. The parameters chosen this way are the softer antenna pattern and the −${-MODEL.single} dB for cells seen alone; the scattering offset could not be pinned down and stays at the 3GPP median.</p>
    </section>

    <section id="mt-limits">
      <h2>What it cannot know</h2>
      <ul>
        <li><b>The network is incomplete.</b> Only cells that contributors happened to see are in the data; real masts are more, so coverage is underestimated, most for docomo and au.</li>
        <li><b>Bands per mast</b> are unknown: "2.1 GHz" means "if every mast carried it". 5G at 3.7 / 4.5 GHz is on few masts.</li>
        <li><b>Antennas are estimates</b>: azimuths ±~25°, heights and tilts from rules, powers typical.</li>
        <li><b>One vertical plane per path.</b> Reflections and street-canyon guiding are a statistical floor, not traced; roofs are flat (PLATEAU LOD1).</li>
        <li><b>Medians</b>, with an assumed spread, until a drive test measures it. Traffic is relative and from assumed weekday curves: no tourists, stations or festivals.</li>
      </ul>
    </section>

    <section id="mt-glossary">
      <h2>Glossary <span lang="ja">用語集</span></h2>
      <p>The words of radio propagation, in Japanese as you meet them on signs, in phone settings and in the operators' coverage maps (エリアマップ).</p>
      ${glossaryHtml()}
    </section>

    <section id="mt-sources">
      <h2>Sources</h2>
      <ul class="mt-sources">
        <li>ITU-R P.526-16 (11/2025), Propagation by diffraction: §2.1 Fresnel zones, §3.1.1 and §3.2 spherical Earth, §4.1 knife edge, §4.5 general terrestrial path.</li>
        <li>ITU-R P.525-4, Calculation of free-space attenuation.</li>
        <li>3GPP TR 38.901 V17, Channel model for frequencies from 0.5 to 100 GHz: Table 7.4.1-1 (UMa), §7.4.3 (O2I building penetration).</li>
        <li>3GPP TR 36.814 V9, Table A.2.1.1-2: antenna pattern. TR 36.942 Annex A: attenuated Shannon bound.</li>
        <li>3GPP TS 36.213 Table 7.2.3-1/-2 (CQI), TS 36.214 (RSRP, RSRQ), TS 36.101 (UE power class).</li>
        <li>M. A. Weissberger, An initial critical summary of models for predicting the attenuation of radio waves by trees, ESD-TR-81-101 (1982).</li>
        <li>Data: OpenCelliD (CC BY-SA 4.0); PLATEAU, MLIT 3D city model, Kyoto City 2025; GSI 5 m elevation (DEM5A); OpenStreetMap (trees, map).</li>
      </ul>
    </section>
    </article>
  </div></div>`;
}

// ---------------------------------------------------------------- the figures
function draw() {
  const $ = (id) => el.querySelector(`#${id}`);
  const cov = ctx.cov, band = BANDS[cov?.state === 'done' ? cov.params.band : 'b1'];

  // pipeline
  $('mt-f-pipeline').innerHTML = svg(720, 120, (() => {
    const steps = [['Cell reports', 'OpenCelliD'], ['Masts, antennas', 'numbering, geometry'], ['Link budget', 'power, gain, pattern'], ['Path per 10 m', 'terrain, buildings'], ['Best cell', 'interference, load'], ['Maps', 'RSRP, SINR, speed…']];
    const w = 108, gap = 14;
    return steps.map(([a, b], i) => {
      const x = i * (w + gap);
      return `<rect class="mt-box" x="${x}" y="30" width="${w}" height="58" rx="8"/><text class="viz-row" x="${x + w / 2}" y="55" text-anchor="middle">${esc(a)}</text><text class="viz-rowsub" x="${x + w / 2}" y="71" text-anchor="middle">${esc(b)}</text>${i < steps.length - 1 ? `<path class="mt-arrow" d="M${x + w + 2},59 L${x + w + gap - 3},59"/>` : ''}`;
    }).join('') + `<text class="viz-tick" x="${(w * 2 + gap) / 2}" y="18" text-anchor="middle">once, when building the data</text><text class="viz-tick" x="${2 * (w + gap) + (4 * w + 3 * gap) / 2}" y="18" text-anchor="middle">in the browser, on the GPU</text>`;
  })(), 'Pipeline');

  // a reconstructed site, how the inputs are built, your spot step by step
  drawSite($('mt-f-site'));
  drawBuild($('mt-f-build'));
  drawSpot($);
  drawStreet($('mt-f-street'));
  drawGpu($('mt-f-gpu'));
  if (ctx.path) {
    profileChart($('mt-f-samp'), ctx.path, { w: 720, h: 240, samples: true });
    profileChart($('mt-f-smooth'), ctx.path, { w: 720, h: 220, layer: 'terrain', smooth: true });
  }
  $('mt-f-check').innerHTML = '<p class="mt-empty">Press the button above.</p>';

  // antenna patterns
  {
    const R = 120, cx = 150, cy = 140, floor = -30;
    const rad = (db) => (R * (Math.max(db, floor) - floor)) / -floor;
    const curve = (bw, am) => range(-180, 180, 181).map((a) => { const g = P.antennaPattern(Math.abs(a), 0, { bwH: bw, am }).a; const r = rad(g); const t = (a * Math.PI) / 180; return `${(cx + r * Math.sin(t)).toFixed(1)},${(cy - r * Math.cos(t)).toFixed(1)}`; }).join(' ');
    let rings = '';
    for (const d of [0, -10, -20]) rings += `<circle class="mt-ring" cx="${cx}" cy="${cy}" r="${rad(d)}"/><text class="viz-tick" x="${cx + 3}" y="${cy - rad(d) + 11}">${d} dB</text>`;
    $('mt-f-polar').innerHTML = `<div class="viz-legend"><span><i style="background:var(--viz-1)"></i>Real panel, 65°</span><span><i style="background:var(--viz-2)"></i>Used here, ${MODEL.bwH}°</span></div>` + svg(300, 280, `${rings}<line class="viz-grid" x1="${cx}" y1="${cy - R - 6}" x2="${cx}" y2="${cy + R + 6}"/><line class="viz-grid" x1="${cx - R - 6}" y1="${cy}" x2="${cx + R + 6}" y2="${cy}"/><polygon class="mt-poly" style="stroke:var(--viz-1)" points="${curve(65, 25)}"/><polygon class="mt-poly" style="stroke:var(--viz-2)" points="${curve(MODEL.bwH, MODEL.ftb)}"/><text class="viz-tick" x="${cx}" y="${cy - R - 10}" text-anchor="middle">boresight</text>`, 'Horizontal antenna pattern');
    const tilt = 8, bwV = band.bwV * MODEL.bwVScale;
    lineChart($('mt-f-vert'), [
      { name: `Panel ${band.bwV}°`, slot: 1, pts: range(-20, 40, 241).map((th) => [th, P.antennaPattern(0, th - tilt, { bwV: band.bwV, slaV: 20 }).a]) },
      { name: `Used ${bwV.toFixed(0)}°`, slot: 2, pts: range(-20, 40, 241).map((th) => [th, P.antennaPattern(0, th - tilt, { bwV, slaV: MODEL.slaV }).a]) },
    ], { w: 360, h: 230, y: [-25, 1], xLabel: 'degrees below the horizon', yLabel: 'dB', markers: [{ x: tilt, y: 0, label: `tilt ${tilt}°` }], readout: (x) => `<b>${x.toFixed(1)}°</b> below the horizon` });
  }
  // tilt geometry
  {
    const h = 30, tilt = 8, bw = 11, edge = 0.6 * 600;
    const W = 700, H = 170, X = (d) => 40 + (d / 520) * (W - 80), Y = (z) => H - 30 - z * 3.2;
    const ray = (deg) => { const d = h / Math.tan((deg * Math.PI) / 180); return Math.min(d, 520); };
    const centre = ray(tilt), upper = ray(tilt - bw / 2);
    $('mt-f-tilt').innerHTML = svg(W, H, `<line class="viz-axis" x1="20" x2="${W - 20}" y1="${Y(0)}" y2="${Y(0)}"/><line class="viz-mast" x1="${X(0)}" x2="${X(0)}" y1="${Y(0)}" y2="${Y(h)}"/>
      <path class="mt-beam" d="M${X(0)},${Y(h)} L${X(upper)},${Y(h - upper * Math.tan(((tilt - bw / 2) * Math.PI) / 180))} L${X(ray(tilt + bw / 2))},${Y(0)} Z"/>
      <line class="viz-ray viz-ray-los" x1="${X(0)}" y1="${Y(h)}" x2="${X(centre)}" y2="${Y(0)}"/>
      <circle class="viz-dot" cx="${X(centre)}" cy="${Y(0)}" r="4" style="fill:var(--viz-ink)"/><text class="viz-note" x="${X(centre)}" y="${Y(0) + 18}" text-anchor="middle">beam centre, ${Math.round(centre)} m</text>
      <circle class="viz-dot" cx="${X(Math.min(upper, 515))}" cy="${Y(Math.max(0, h - upper * Math.tan(((tilt - bw / 2) * Math.PI) / 180)))}" r="4" style="fill:var(--viz-2)"/><text class="viz-note" x="${X(Math.min(upper, 505))}" y="${Y(0) - 8}" text-anchor="end">upper −3 dB edge: cell edge ${Math.round(edge)} m</text>
      <text class="viz-note" x="${X(0) + 8}" y="${Y(h) - 6}">${h} m, tilt ${tilt}°, beam ${bw}°</text>`, 'Downtilt geometry');
  }

  // free space
  lineChart($('mt-f-fspl'), CMP.map(([k, slot]) => ({ name: BANDS[k].label, slot, pts: logRange(10, 10000, 60).map((d) => [d, P.fspl(d, BANDS[k].f)]) })),
    { log: true, x: [10, 10000], y: [40, 130], xFmt: (v) => (v >= 1000 ? `${v / 1000} km` : `${v} m`), xLabel: 'distance', yLabel: 'loss, dB', readout: (d) => `<b>${km(d)}</b><br>${CMP.map(([k]) => `${BANDS[k].label}: ${P.fspl(d, BANDS[k].f).toFixed(1)} dB`).join('<br>')}` });

  // Fresnel zone (interactive)
  const fz = () => {
    const f = +$('mt-fz-f').value, d = +$('mt-fz-d').value, lam = P.lambda(f), r = P.fresnelRadius(d / 2, d / 2, lam);
    $('mt-fz-fo').textContent = `${f} MHz`; $('mt-fz-do').textContent = km(d);
    const W = 700, H = 170, sx = (W - 80) / d, rv = Math.min(60, r * 4);
    let pts = '', pts2 = '';
    for (const x of range(0, d, 60)) { const rr = (P.fresnelRadius(Math.max(x, 0.01), Math.max(d - x, 0.01), lam) / r) * rv; pts += `${(40 + x * sx).toFixed(1)},${(85 - rr).toFixed(1)} `; pts2 = `${(40 + x * sx).toFixed(1)},${(85 + rr).toFixed(1)} ` + pts2; }
    $('mt-f-fresnel').innerHTML = svg(W, H, `<polygon class="viz-fresnel" points="${pts}${pts2}"/><line class="viz-ray viz-ray-los" x1="40" y1="85" x2="${W - 40}" y2="85"/><path class="viz-term" d="M35,95 L40,82 L45,95 Z"/><circle class="viz-dot" cx="${W - 40}" cy="85" r="4.5" style="fill:var(--viz-ink)"/>
      <line class="viz-horizon" x1="${W / 2}" y1="${85 - rv}" x2="${W / 2}" y2="85"/><text class="viz-note" x="${W / 2 + 8}" y="${85 - rv / 2}">R₁ = ${r.toFixed(1)} m at the middle</text>
      <text class="viz-tick" x="40" y="${H - 8}">antenna</text><text class="viz-tick" x="${W - 40}" y="${H - 8}" text-anchor="end">receiver, ${km(d)} · λ = ${(lam * 100).toFixed(1)} cm (heights × ${(rv / r).toFixed(1)})</text>`, 'First Fresnel zone');
  };
  $('mt-fz-f').oninput = $('mt-fz-d').oninput = fz; fz();

  // knife edge (interactive) and J(ν)
  const jnu = (hv) => {
    const d1 = 600, d2 = 400, lam = P.lambda(band.f), v = P.fresnelNu(hv, d1, d2, lam), J = P.knifeEdge(v);
    $('mt-ke-ho').textContent = `${fmt(hv, 1)} m → ν = ${fmt(v, 2)}, ${J.toFixed(1)} dB`;
    const W = 360, H = 200, X = (x) => 20 + (x / 1000) * (W - 40), Y = (z) => 120 - z * 2.2;
    const r1 = P.fresnelRadius(d1, d2, lam);
    let fzp = '', fzq = '';
    for (const x of range(0, 1000, 40)) { const rr = P.fresnelRadius(Math.max(x, 0.01), Math.max(1000 - x, 0.01), lam); fzp += `${X(x).toFixed(1)},${Y(rr).toFixed(1)} `; fzq = `${X(x).toFixed(1)},${Y(-rr).toFixed(1)} ` + fzq; }
    $('mt-f-knife').innerHTML = svg(W, H, `<polygon class="viz-fresnel" points="${fzp}${fzq}"/><line class="viz-ray viz-ray-${hv > 0 ? 'buildings' : 'los'}" x1="${X(0)}" y1="${Y(0)}" x2="${X(1000)}" y2="${Y(0)}"/>
      <path class="viz-building" d="M${X(d1) - 3},${H - 10} L${X(d1) - 3},${Y(hv)} L${X(d1) + 3},${Y(hv)} L${X(d1) + 3},${H - 10} Z"/>
      <text class="viz-note" x="${X(d1) + 8}" y="${Y(hv) - 4}">h = ${fmt(hv, 1)} m</text><text class="viz-tick" x="${X(0)}" y="${H - 2}">antenna, ${d1} m</text><text class="viz-tick" x="${X(1000)}" y="${H - 2}" text-anchor="end">${d2} m, receiver · R₁ = ${r1.toFixed(1)} m</text>`, 'Knife edge');
    lineChart($('mt-f-jnu'), [{ name: 'J(ν)', slot: 1, pts: range(-3, 10, 131).map((x) => [x, P.knifeEdge(x)]) }], { w: 360, h: 200, x: [-3, 10], y: [0, 35], xLabel: 'ν', yLabel: 'dB', markers: [{ x: Math.max(-3, Math.min(10, v)), y: P.knifeEdge(Math.max(-3, Math.min(10, v))), label: `${J.toFixed(1)} dB` }], readout: (x) => `ν = <b>${x.toFixed(2)}</b>: ${P.knifeEdge(x).toFixed(1)} dB` });
  };
  $('mt-ke-h').oninput = () => jnu(+$('mt-ke-h').value); jnu(+$('mt-ke-h').value);

  // Bullington on a real path
  if (ctx.path) {
    const t = ctx.path;
    profileChart($('mt-f-bull'), t, { w: 720, h: 260 });
    const B = t.dsm, T = t.terrain;
    $('mt-bull-num').innerHTML = `<table class="mt-table"><tbody>
      <tr><td>Terrain alone</td><td>${T.ba.los ? `line of sight, largest ν ${T.ba.point ? fmt(T.ba.point.v, 2) : '–'}` : `Bullington point ν ${fmt(T.ba.point.v, 2)}`}</td><td>L<sub>ba</sub> ${T.Lba.toFixed(1)} dB</td></tr>
      <tr><td>Smooth Earth</td><td>terminals ${T.smooth.htsp.toFixed(1)} m and ${T.smooth.hrsp.toFixed(1)} m above the fitted surface</td><td>L<sub>sph</sub> ${T.Lsph.toFixed(1)}, L<sub>bs</sub> ${T.Lbs.toFixed(1)} dB</td></tr>
      <tr><td>Terrain + buildings</td><td>${B.los ? `line of sight, largest ν ${B.point ? fmt(B.point.v, 2) : '–'}` : `Bullington point ν ${fmt(B.point.v, 2)}`}: J(ν) ${B.Luc.toFixed(1)} dB + taper ${(B.Lb - B.Luc).toFixed(1)} dB</td><td>L<sub>b</sub> ${B.Lb.toFixed(1)} dB</td></tr>
      <tr><td>What buildings add</td><td>E<sub>b</sub> ${t.Eb.toFixed(1)} dB against the scattering floor E<sub>s</sub> ${t.Es.toFixed(1)} dB</td><td>L<sub>urban</sub> ${t.Eu.toFixed(1)} dB</td></tr>
      <tr><td>Result</td><td>free space ${t.fspl.toFixed(1)} + terrain ${T.L.toFixed(1)} + urban ${t.Eu.toFixed(1)} + trees ${t.foliage.L.toFixed(1)}${t.indoor ? ` + indoors ${(t.bel + t.Lin).toFixed(1)}` : ''}</td><td>RSRP ${fmt(t.rsrp, 1)} dBm</td></tr></tbody></table>`;
  } else $('mt-f-bull').innerHTML = '<p class="mt-empty">No path yet: run a simulation and click the ground.</p>';

  // spherical Earth
  lineChart($('mt-f-sph'), CMP.slice(0, 2).map(([k, slot]) => ({ name: BANDS[k].label, slot, pts: range(500, 20000, 80).map((d) => [d / 1000, P.sphericalEarth(d, 25, 1.5, BANDS[k].f)]) })),
    { x: [0.5, 20], y: [0, Math.max(5, ...range(500, 20000, 40).map((d) => P.sphericalEarth(d, 25, 1.5, 773)))], xLabel: 'km', yLabel: 'dB', readout: (d) => `<b>${d.toFixed(1)} km</b>: ${CMP.slice(0, 2).map(([k]) => `${BANDS[k].label} ${P.sphericalEarth(d * 1000, 25, 1.5, BANDS[k].f).toFixed(1)} dB`).join(', ')}` });

  // the urban floor and the combination
  lineChart($('mt-f-es'), CMP.map(([k, slot]) => ({ name: BANDS[k].label, slot, pts: logRange(20, 5000, 60).map((d) => [d, P.umaNlos(Math.hypot(d, 23.5), BANDS[k].f / 1000, 25, 1.5) - P.fspl(Math.hypot(d, 23.5), BANDS[k].f)]) })),
    { w: 360, h: 230, log: true, x: [20, 5000], y: [0, 50], xFmt: (v) => (v >= 1000 ? `${v / 1000} km` : `${v} m`), xLabel: 'distance', yLabel: 'E_s, dB', readout: (d) => `<b>${km(d)}</b><br>${CMP.map(([k]) => `${BANDS[k].label}: ${(P.umaNlos(Math.hypot(d, 23.5), BANDS[k].f / 1000, 25, 1.5) - P.fspl(Math.hypot(d, 23.5), BANDS[k].f)).toFixed(1)} dB`).join('<br>')}` });
  const comb = (eb, es) => -10 * lg(10 ** (-eb / 10) + 10 ** (-es / 10));
  lineChart($('mt-f-comb'), [{ name: 'E_s 20 dB', slot: 1, pts: range(0, 60, 61).map((x) => [x, comb(x, 20)]) }, { name: 'E_s 30 dB', slot: 2, pts: range(0, 60, 61).map((x) => [x, comb(x, 30)]) }],
    { w: 360, h: 230, x: [0, 60], y: [0, 35], xLabel: 'building diffraction E_b, dB', yLabel: 'L_urban, dB', readout: (x) => `E<sub>b</sub> <b>${x.toFixed(0)} dB</b>: ${comb(x, 20).toFixed(1)} / ${comb(x, 30).toFixed(1)} dB` });

  // trees, indoor
  lineChart($('mt-f-trees'), [['b19', 1], ['b1', 2], ['n78', 3]].map(([k, slot]) => ({ name: BANDS[k].label, slot, pts: range(0, 200, 101).map((d) => [d, P.foliage(d, BANDS[k].f / 1000)]) })),
    { x: [0, 200], y: [0, 40], xLabel: 'm of crowns crossed', yLabel: 'dB', readout: (d) => `<b>${d.toFixed(0)} m</b>: ${[['b19'], ['b1'], ['n78']].map(([k]) => `${BANDS[k].label} ${P.foliage(d, BANDS[k].f / 1000).toFixed(1)} dB`).join(', ')}` });
  lineChart($('mt-f-bel'), [{ name: 'Traditional', slot: 1, pts: range(0.5, 6, 56).map((f) => [f, P.buildingEntryLoss(f, 'low')]) }, { name: 'Modern glass', slot: 2, pts: range(0.5, 6, 56).map((f) => [f, P.buildingEntryLoss(f, 'high')]) }],
    { x: [0.5, 6], y: [0, 40], xLabel: 'GHz', yLabel: 'dB', markers: [{ x: band.f / 1000, y: P.buildingEntryLoss(band.f / 1000, 'low'), label: band.label }], readout: (f) => `<b>${f.toFixed(2)} GHz</b>: ${P.buildingEntryLoss(f, 'low').toFixed(1)} / ${P.buildingEntryLoss(f, 'high').toFixed(1)} dB` });

  // resource block
  {
    const W = 700, H = 120, cw = 44, x0 = 30;
    const rs = new Set([0, 3, 6, 9]);
    let cells = '';
    for (let i = 0; i < 12; i++) cells += `<rect class="${rs.has(i) ? 'mt-re-rs' : 'mt-re'}" x="${x0 + i * (cw + 4)}" y="30" width="${cw}" height="40" rx="4"/><text class="${rs.has(i) ? 'mt-re-t' : 'viz-rowsub'}" x="${x0 + i * (cw + 4) + cw / 2}" y="54" text-anchor="middle">${rs.has(i) ? 'RS' : 'data'}</text>`;
    $('mt-f-rb').innerHTML = svg(W, H, `${cells}<text class="viz-tick" x="${x0}" y="20">12 subcarriers × 15 kHz on one OFDM symbol with reference signals (two antenna ports)</text><text class="viz-note" x="${x0}" y="96">RSRP: the power of one RS element</text><text class="viz-note" x="${x0 + 330}" y="96">RSSI: all 12, from every cell, data busy by the load, + noise</text>`, 'Resource block');
  }
  // spectral efficiency
  {
    const sh = (x) => Math.log2(1 + 10 ** (x / 10));
    const steps = [];
    for (const row of P.CQI1) steps.push([row[4], row[3]]);
    const stepPts = [[-10, 0]];
    for (let i = 0; i < steps.length; i++) { stepPts.push([steps[i][0], stepPts[stepPts.length - 1][1]], [steps[i][0], steps[i][1]]); }
    stepPts.push([30, steps[steps.length - 1][1]]);
    lineChart($('mt-f-se'), [
      { name: 'Shannon', slot: 1, pts: range(-10, 30, 161).map((x) => [x, sh(x)]) },
      { name: 'Used here', slot: 2, pts: range(-10, 30, 161).map((x) => [x, P.shannon(x, { max: 7.41 })]) },
      { name: 'CQI table 1', slot: 3, pts: stepPts },
    ], { x: [-10, 30], y: [0, 10], xLabel: 'SINR, dB', yLabel: 'bit/s/Hz', bands: P.MODULATION.map(([name, thr], i, a) => ({ x0: Math.max(-10, thr), x1: i ? a[i - 1][1] : 30, label: name, fill: i % 2 === 0 })), readout: (x) => { const c = P.cqiOf(x); return `SINR <b>${x.toFixed(1)} dB</b><br>Shannon ${sh(x).toFixed(2)}, used ${P.shannon(x, { max: 7.41 }).toFixed(2)} bit/s/Hz<br>${c ? `CQI ${c[0]}: ${c[1]}, ${c[3]} bit/symbol` : 'below CQI 1'}`; } });
  }
  // speed
  {
    const lte = (x) => P.shannon(x, { max: 7.41 }) * (x > 12 ? 2 : 1) * 20 * 0.72;
    const nr = (x) => P.shannon(x, { max: 7.41 }) * (x > 12 ? 4 : 1) * 100 * 0.72 * TDD.dl;
    lineChart($('mt-f-speed'), [{ name: 'LTE 20 MHz', slot: 1, pts: range(-8, 30, 153).map((x) => [x, lte(x)]) }, { name: '5G 100 MHz', slot: 3, pts: range(-8, 30, 153).map((x) => [x, nr(x)]) }],
      { x: [-8, 30], y: [0, Math.ceil(nr(30) / 200) * 200], xLabel: 'SINR, dB', yLabel: 'Mbps', readout: (x) => `SINR <b>${x.toFixed(1)} dB</b>: LTE ${lte(x).toFixed(0)}, 5G ${nr(x).toFixed(0)} Mbps` });
  }
  // uplink
  {
    const ul = (rsrp, b) => {
      const s0 = 10 ** ((UPLINK.ue + rsrp - (b.pRE - 1) + 174 - UPLINK.nf - 10 * lg(1 + 4 * 0.5)) / 10), B = Math.min(0.9 * b.bw * 1e6, s0 * 10);
      return B * Math.min(0.6 * Math.log2(1 + s0 / B), UPLINK.max) * 0.86e-6 * (b.tdd ? TDD.ul : 1);
    };
    lineChart($('mt-f-ul'), [{ name: 'LTE 2.1 GHz', slot: 1, pts: range(-125, -60, 131).map((r) => [r, ul(r, BANDS.b1)]) }, { name: '5G 3.7 GHz', slot: 3, pts: range(-125, -60, 131).map((r) => [r, ul(r, BANDS.n78)]) }],
      { x: [-125, -60], y: [0, 80], xLabel: 'RSRP, dBm', yLabel: 'Mbps', readout: (r) => `RSRP <b>${fmt(r, 1)} dBm</b>: LTE ${ul(r, BANDS.b1).toFixed(1)}, 5G ${ul(r, BANDS.n78).toFixed(1)} Mbps` });
  }
  // reliability (interactive margin)
  const sg = VARIABILITY.out, rho = VARIABILITY.correlation;
  const Phi = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
  const two = (m) => {
    const GH = [[-2.0201828705, 0.0199532421], [-0.9585724646, 0.3936193232], [0, 0.9453087205], [0.9585724646, 0.3936193232], [2.0201828705, 0.0199532421]];
    let fail = 0;
    for (const [x, w] of GH) { const z = Math.SQRT2 * x * Math.sqrt(rho) * sg, p = Phi((m + z) / (sg * Math.sqrt(1 - rho))); fail += w * (1 - p) * (1 - p); }
    return 1 - fail / Math.sqrt(Math.PI);
  };
  const rel = () => {
    const m = +$('mt-rel-m').value;
    $('mt-rel-mo').textContent = `${fmt(m, 1)} dB → ${(100 * Phi(m / sg)).toFixed(1)}% (two cells ${(100 * two(m)).toFixed(1)}%)`;
    const W = 360, H = 200, X = (v) => 20 + ((v + 30) / 60) * (W - 40), pdf = (v) => Math.exp(-0.5 * ((v - m) / sg) ** 2);
    let area = `${X(-30)},${H - 30} `, curve = '';
    for (const v of range(-30, 30, 121)) { const y = H - 30 - pdf(v) * 130; curve += `${X(v).toFixed(1)},${y.toFixed(1)} `; if (v <= 0) area += `${X(v).toFixed(1)},${y.toFixed(1)} `; }
    area += `${X(0)},${H - 30}`;
    $('mt-f-pdf').innerHTML = svg(W, H, `<polygon class="mt-fail" points="${area}"/><polyline class="viz-line" style="stroke:var(--viz-1)" points="${curve}"/><line class="viz-axis" x1="20" x2="${W - 20}" y1="${H - 30}" y2="${H - 30}"/><line class="viz-horizon" x1="${X(0)}" x2="${X(0)}" y1="20" y2="${H - 30}"/><text class="viz-note" x="${X(0) - 6}" y="32" text-anchor="end">threshold</text><text class="viz-note" x="${X(m)}" y="${H - 165}" text-anchor="middle">median</text><text class="viz-tick" x="${X(0)}" y="${H - 14}" text-anchor="middle">${VARIABILITY.threshold} dBm</text><text class="viz-tick" x="${W - 20}" y="${H - 14}" text-anchor="end">σ = ${sg} dB</text>`, 'Shadowing distribution');
    lineChart($('mt-f-rel'), [{ name: 'One cell', slot: 1, pts: range(-15, 25, 81).map((x) => [x, 100 * Phi(x / sg)]) }, { name: 'Two cells', slot: 2, pts: range(-15, 25, 81).map((x) => [x, 100 * two(x)]) }],
      { w: 360, h: 200, x: [-15, 25], y: [0, 100], xLabel: 'margin, dB', yLabel: '%', markers: [{ x: m, y: 100 * Phi(m / sg) }], readout: (x) => `margin <b>${x.toFixed(1)} dB</b>: ${(100 * Phi(x / sg)).toFixed(1)}% / ${(100 * two(x)).toFixed(1)}%` });
  };
  $('mt-rel-m').oninput = rel; rel();

  // traffic profiles
  const H24 = range(0, 23, 24);
  lineChart($('mt-f-hours'), [
    { name: 'Homes', slot: 1, pts: H24.map((h) => [h, 100 * TRAFFIC.occupancy[0][h]]) },
    { name: 'Business', slot: 2, pts: H24.map((h) => [h, 100 * TRAFFIC.occupancy[1][h]]) },
    { name: 'Schools', slot: 3, pts: H24.map((h) => [h, 100 * TRAFFIC.occupancy[2][h]]) },
    { name: 'Data/person', slot: 4, pts: H24.map((h) => [h, 100 * TRAFFIC.usage[h]]) },
  ], { x: [0, 23], y: [0, 100], xTicks: [0, 3, 6, 9, 12, 15, 18, 21], xFmt: (v) => `${v}:00`, xLabel: 'hour', yLabel: '% of peak', readout: (h) => { const i = Math.round(h); return `<b>${i}:00</b><br>homes ${Math.round(100 * TRAFFIC.occupancy[0][i])}%, business ${Math.round(100 * TRAFFIC.occupancy[1][i])}%<br>schools ${Math.round(100 * TRAFFIC.occupancy[2][i])}%, data ${Math.round(100 * TRAFFIC.usage[i])}%`; } });

  // validation bars (grouped: model vs nearest-mast guess)
  {
    const R = [['docomo', 67.1, 60.8], ['au', 80.3, 77.5], ['SoftBank', 75.7, 71.5], ['Rakuten', 78.9, 72.5]];
    const W = 700, H = 210, m = { l: 80, r: 50, t: 10, b: 26 }, X = (v) => m.l + ((v - 50) / 40) * (W - m.l - m.r);
    let g = '';
    for (const t of ticks(50, 90, 4)) g += `<line class="viz-grid" x1="${X(t)}" x2="${X(t)}" y1="${m.t}" y2="${H - m.b}"/><text class="viz-tick" x="${X(t)}" y="${H - 8}" text-anchor="middle">${t}%</text>`;
    R.forEach(([name, a, b], i) => {
      const y = m.t + 8 + i * 46;
      g += `<text class="viz-row" x="0" y="${y + 16}">${name}</text>`;
      g += `<rect style="fill:var(--viz-1)" x="${X(50)}" y="${y}" width="${X(a) - X(50)}" height="14" rx="3"/><text class="viz-val" x="${X(a) + 6}" y="${y + 11}">${a}%</text>`;
      g += `<rect style="fill:var(--viz-mute)" x="${X(50)}" y="${y + 17}" width="${X(b) - X(50)}" height="14" rx="3"/><text class="viz-val" x="${X(b) + 6}" y="${y + 28}">${b}%</text>`;
    });
    $('mt-f-valid').innerHTML = `<div class="viz-legend"><span><i style="background:var(--viz-1)"></i>This model</span><span><i style="background:var(--viz-mute)"></i>Nearest mast</span></div>` + svg(W, H, g, 'Validation');
  }
}

// a site drawn from the data: the selected one, else the busiest of the run's operator
function drawSite(box) {
  const cov = ctx.cov, data = cov?.cells;
  if (!data) { box.innerHTML = '<p class="mt-empty">The network data is not loaded.</p>'; return; }
  const sel = ctx.site ?? null;
  let si = sel;
  if (si === null) {
    let best = -1;
    data.sites.forEach((s, i) => { if (s[5] >= 3 && (cov.params ? s[2] === cov.params.op : true)) { const n = data.sectors.slice(s[4], s[4] + s[5]).reduce((a, t) => a + t[6], 0); if (n > best) { best = n; si = i; } } });
  }
  const s = data.sites[si], secs = data.sectors.slice(s[4], s[4] + s[5]);
  const obs = data.observed.filter(([, , g]) => g >= s[4] && g < s[4] + s[5]);
  const ext = Math.max(150, ...obs.map(([x, z]) => Math.hypot(x - s[0], z - s[1]))) * 1.15;
  const W = 700, H = 260, k = (H / 2 - 20) / ext, X = (x) => W / 2 + (x - s[0]) * k, Y = (z) => H / 2 + (z - s[1]) * k;
  const slots = Array.from({ length: 8 }, (_, i) => `var(--viz-${i + 1})`); // the eight validated categorical slots
  let g = `<circle class="mt-ring" cx="${W / 2}" cy="${H / 2}" r="${100 * k}"/><text class="viz-tick" x="${W / 2 + 100 * k + 4}" y="${H / 2 - 3}">100 m</text>`;
  secs.forEach((t, i) => {
    if (t[1] < 0) return;
    const a = (t[1] * Math.PI) / 180, L = ext * 0.9;
    g += `<line class="viz-line" style="stroke:${slots[i % 8]}" x1="${W / 2}" y1="${H / 2}" x2="${W / 2 + Math.sin(a) * L * k}" y2="${H / 2 - Math.cos(a) * L * k}"/><text class="viz-note" x="${W / 2 + Math.sin(a) * L * k * 1.04}" y="${H / 2 - Math.cos(a) * L * k * 1.04}" text-anchor="middle">${t[1]}°</text>`;
  });
  for (const [x, z, gi] of obs) g += `<circle class="viz-dot" cx="${X(x).toFixed(1)}" cy="${Y(z).toFixed(1)}" r="4" style="fill:${slots[(gi - s[4]) % 8]}"/>`;
  g += `<rect x="${W / 2 - 5}" y="${H / 2 - 5}" width="10" height="10" style="fill:var(--viz-ink)"/>`;
  const op = data.operators[s[2]];
  box.innerHTML = svg(W, H, g, 'A reconstructed site') + `<p class="mt-figsub">${esc(op.name)} eNodeB ${s[3]}: ${obs.length} measured cell centres, ${secs.length} antenna${secs.length > 1 ? 's' : ''}.</p>`;
}

// error function (Abramowitz & Stegun 7.1.26, |ε| < 1.5e-7)
function erf(x) {
  const s = Math.sign(x), a = Math.abs(x), t = 1 / (1 + 0.3275911 * a);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a));
}

// ---------------------------------------------------------------- "your spot, step by step": the clicked path,
// every formula with that spot's own numbers
const n1 = (v) => fmt(v, 1), n2 = (v) => fmt(v, 2);
const step = (k, title, body, figId = '', sec = '') => `<div class="mt-step"><div class="mt-stepn">${k}</div><div class="mt-stepb"><h3>${title}${sec ? ` <a class="mt-more" href="#mt-${sec}" data-s="${sec}">the theory</a>` : ''}</h3>${body}${figId ? `<div class="mt-stepfig viz" id="${figId}"></div>` : ''}</div></div>`;
function bullText(B, t, what) {
  const D = t.D, Dk = D / 1000;
  if (!B.point) return `<p>No profile points between the ends: no ${what} loss.</p>`;
  const v = B.point.v;
  if (B.los && v <= -0.78) return `<p>The direct line clears every point by more than 0.55 of the first Fresnel radius (the largest ν is ${n2(v)}, below −0.78): J(ν) = 0, so L = 0 dB.</p>`;
  const line = (t.rx.h * (Dk - B.point.d) + t.tx.h * B.point.d) / Dk; // the direct line's height at the point
  const fromA = D - B.point.d * 1000, hAbove = B.point.h - line;
  const J = B.Luc, taper = B.Lb - B.Luc;
  const where = B.los
    ? `The direct line passes nothing, but the point ${km(fromA)} from the antenna reaches ${n1(hAbove)} m ${hAbove >= 0 ? 'above' : 'below'} it, into the first Fresnel zone`
    : `The horizon lines from the two ends meet ${km(fromA)} from the antenna, ${n1(hAbove)} m above the direct line: the Bullington point`;
  return `<p>${where}.</p>${eq(`ν = ${n2(hAbove)} · √( (2 / ${t.lam.toFixed(4)}) · (1/${fromA.toFixed(1)} + 1/${(D - fromA).toFixed(1)}) ) = ${n2(v)}<br>J(ν) = 6.9 + 20 log<sub>10</sub>( √((${n2(v)} − 0.1)² + 1) + ${n2(v)} − 0.1 ) = ${n1(J)} dB<br>L<sub>b</sub> = ${n1(J)} + [1 − e<sup>−${n1(J)}/6</sup>] · (10 + 0.02 · ${Dk.toFixed(2)}) = ${n1(J)} + ${n1(taper)} = ${n1(B.Lb)} dB`)}`;
}
function spotSection() {
  const t = ctx.path, pr = ctx.probe, cov = ctx.cov;
  if (!t || !pr || cov?.state !== 'done') {
    return `<section id="mt-spot"><h2>Your spot, step by step</h2>
      <p>Click any spot on the map after a simulation, then come back here (or press <i>Step by step</i> in the radio path panel): this section follows that one signal from the antenna to the spot, every formula with its own numbers.</p>
      <div class="mt-cta"><button class="btn primary mt-pick">Pick a spot on the map</button></div></section>`;
  }
  const A = t.antenna, f = t.f, fG = f / 1000, T = t.terrain, alone = cov.params.site !== null;
  const brg = (Math.atan2(t.x - t.tx.x, -(t.z - t.tx.z)) * 180) / Math.PI;
  const azDeg = Math.round(((t.sector.az * 180) / Math.PI + 360) % 360);
  const v = probeValues(pr, cov);
  const L = SIM.uSimLoad.value, Nmw = SIM.uSimNoise.value;
  const S = 10 ** (pr.rsrp / 10), Tt = 10 ** (pr.total / 10), Iu = 10 ** (pr.iFull / 10), Iw = Math.max(Tt - S, 0) * L;
  const rsrqV = 10 * lg(S / (S * (4 + 8 * pr.load) + 4 * Iu + 8 * Iw + 12 * Nmw));
  const cqi = P.cqiOf(pr.sinr), mod = pr.sinr >= 22.7 ? '256QAM' : cqi ? cqi[1] : 'none';
  const hBS = Math.min(150, Math.max(10, t.tx.h - t.tx.ground));
  const plL = P.umaLos(t.d3, fG, hBS, 1.5), plN = P.umaNlosPrime(t.d3, fG, 1.5);
  const sg = t.indoor ? cov.sigma.in : cov.sigma.out, margin = pr.rsrp - VARIABILITY.threshold;
  const one = 0.5 * (1 + erf(margin / sg / Math.SQRT2));
  const se = P.shannon(pr.sinr, { max: SIM.uSimMax.value }), layers = pr.sinr > 12 ? SIM.uSimLayers.value : 1;
  const steps = [
    step(1, 'The antenna', `<p>${A.omni ? 'A cell seen alone in the data, modelled as an omni antenna' : `The serving antenna points ${azDeg}° (clockwise from north), tilted ${n1(A.tilt)}° down`}, ${t.tx.hAg.toFixed(0)} m above the ground (${t.tx.h.toFixed(0)} m above sea level). The spot lies at a bearing of ${Math.round((brg + 360) % 360)}°${A.omni ? '' : `, ${A.phi.toFixed(0)}° off the beam's axis`}, ${n1(A.elev)}° below the horizon as seen from the antenna: ${Math.abs(A.theta).toFixed(1)}° ${A.theta >= 0 ? 'below' : 'above'} the beam centre.</p>
      ${eq(`${A.omni ? 'A<sub>H</sub> = 0 (omni)' : `A<sub>H</sub> = −min[12 · (${A.phi.toFixed(1)} / ${A.bwH})², ${MODEL.ftb}] = ${n1(A.aH)} dB`}<br>A<sub>V</sub> = −min[12 · (${n1(A.theta)} / ${A.bwV.toFixed(1)})², ${MODEL.slaV}] = ${n1(A.aV)} dB<br>EIRP per resource element = ${n1(A.pRE)} + ${n1(A.gain)} + (${n1(A.a)}) = ${n1(A.eirp)} dBm`)}`, 'mt-s-ant', 'antennas'),
    step(2, 'The distance', `<p>${km(t.D)} along the ground, ${n1(t.tx.h - t.rx.h)} m of height difference: ${km(t.d3)} in a straight line.</p>${eq(`L<sub>fs</sub> = 20 log<sub>10</sub>(${t.d3.toFixed(1)}) + 20 log<sub>10</sub>(${f}) − 27.55 = ${n1(20 * lg(t.d3))} + ${n1(20 * lg(f))} − 27.55 = ${n1(t.fspl)} dB`)}`, '', 'free'),
    step(3, 'The terrain', `${bullText(T.ba, t, 'terrain')}${T.Lsph > 0 ? `<p>Over a smooth curved surface fitted to this profile the ends stand ${n1(T.smooth.htsp)} m and ${n1(T.smooth.hrsp)} m high: spherical-Earth loss ${n1(T.Lsph)} dB against ${n1(T.Lbs)} dB for Bullington on that surface, so ${n1(Math.max(T.Lsph - T.Lbs, 0))} dB is added.</p>` : `<p>The smooth-Earth term adds nothing here: over a surface fitted to the profile the ends stand ${n1(T.smooth.htsp)} m and ${n1(T.smooth.hrsp)} m high, enough clearance at ${km(t.D)}.</p>`}<p><b>L<sub>terrain</sub> = ${n1(T.L)} dB.</b></p>`, 'mt-s-ter', 'bullington'),
    step(4, 'The buildings', `${bullText(t.dsm, t, 'building')}<p>What the buildings add by diffraction: E<sub>b</sub> = ${n1(t.dsm.Lb)} − ${n1(T.Lba)} = ${n1(t.Eb)} dB. Against it, the energy that reaches a street by reflection and scattering (3GPP urban macro):</p>
      ${eq(`PL<sub>NLoS</sub> = max(${n1(plL)}, 13.54 + 39.08 log<sub>10</sub>(${t.d3.toFixed(1)}) + 20 log<sub>10</sub>(${fG.toFixed(3)})) = ${n1(Math.max(plL, plN))} dB<br>E<sub>s</sub> = ${n1(Math.max(plL, plN))} − ${n1(t.fspl)} + ${fmt(MODEL.scatter)} = ${n1(t.Es)} dB<br>L<sub>urban</sub> = −10 log<sub>10</sub>(10<sup>−${n1(t.Eb)}/10</sup> + 10<sup>−${n1(t.Es)}/10</sup>) = ${n1(t.Eu)} dB`)}
      <p>${t.Eb < 0.05 ? 'Nothing in the way: the buildings cost nothing (the scattered energy even adds a hair).' : t.Es < t.Eb ? 'The scattered energy is stronger than what bends over the roofs: it sets the level.' : 'Diffraction over the roofs brings more than the scattering floor: it sets the level.'}</p>`, 'mt-s-bld', 'city'),
    step(5, 'Trees', t.foliage.depth > 0 ? `<p>The ray crosses ${n1(t.foliage.depth)} m of tree crowns above the roofs.</p>${eq(t.foliage.depth < 14 ? `L = 0.45 · ${fG.toFixed(3)}<sup>0.284</sup> · ${n1(t.foliage.depth)} = ${n1(t.foliage.L)} dB` : `L = 1.33 · ${fG.toFixed(3)}<sup>0.284</sup> · ${n1(t.foliage.depth)}<sup>0.588</sup> = ${n1(t.foliage.L)} dB`)}` : '<p>The ray crosses no tree crowns: 0 dB.</p>', '', 'trees'),
    step(6, 'Into the building', t.indoor ? `<p>The spot is inside a building, on the ground floor (${cov.params.bel === 'high' ? 'modern glass' : 'traditional'} construction), ${t.dIn < 1 ? 'just behind the wall' : `${n1(t.dIn)} m behind the wall`}.</p>${eq(cov.params.bel === 'high' ? `L<sub>BEL</sub> = 5 − 10 log<sub>10</sub>(0.7 · 10<sup>−${n1(P.MATERIAL.irrGlass(fG))}/10</sup> + 0.3 · 10<sup>−${n1(P.MATERIAL.concrete(fG))}/10</sup>) = ${n1(t.bel)} dB` : `L<sub>BEL</sub> = 5 − 10 log<sub>10</sub>(0.3 · 10<sup>−${n1(P.MATERIAL.glass(fG))}/10</sup> + 0.7 · 10<sup>−${n1(P.MATERIAL.concrete(fG))}/10</sup>) = ${n1(t.bel)} dB<br>inside: 0.5 · ${n1(Math.min(t.dIn, 25))} = ${n1(t.Lin)} dB`)}` : '<p>The spot is outdoors, 1.5 m above the street: no entry loss.</p>', '', 'indoor'),
    step(7, 'The received power', `${eq(`RSRP = ${n1(A.eirp)} − ${n1(t.fspl)} − ${n1(T.L)} − ${n1(t.Eu)} − ${n1(t.foliage.L)} − ${n1(t.bel + t.Lin)}${Math.abs(t.cal) > 0.05 ? ` + (${n1(t.cal)})` : ''} = <b>${n1(t.rsrp)} dBm</b>`)}<p>The map shows ${n1(pr.rsrp)} dBm at this cell: the same computation on the GPU.</p>`, 'mt-s-wf', 'overview'),
    step(8, alone ? 'Noise' : 'Interference', alone ? `<p>The site is simulated alone: no other cell transmits, only noise counts.</p>${eq(`N = −174 + 10 log<sub>10</sub>(15,000) + ${t.band.nf} = ${n1(10 * lg(Nmw))} dBm<br>SNR = ${n1(pr.rsrp)} − (${n1(10 * lg(Nmw))}) = ${n1(pr.sinr)} dB`)}`
      : `<p>Every other cell of the operator on this band arrives too: ${n1(pr.iFull)} dBm in all at full load; ${cov.params.load === 'time' ? 'each weighted by its own load at this hour' : `at ${Math.round(L * 100)}% load`}, ${n1(10 * lg(Math.max(Iw, 1e-30)))} dBm. ${pr.n6 ? `${pr.n6} of them within 6 dB of the server.` : 'None within 6 dB of the server.'}</p>
      ${eq(`N = −174 + 10 log<sub>10</sub>(15,000) + ${t.band.nf} = ${n1(10 * lg(Nmw))} dBm<br>SINR = ${n1(pr.rsrp)} − 10 log<sub>10</sub>(10<sup>${n1(10 * lg(Math.max(Iw, 1e-30)))}/10</sup> + 10<sup>${n1(10 * lg(Nmw))}/10</sup>) = ${n1(pr.sinr)} dB<br>RSRQ = ${n1(rsrqV)} dB`)}`, 'mt-s-int', 'quality'),
    step(9, 'Modulation and speed', `<p>${cqi ? `At ${n1(pr.sinr)} dB the scheduler can use CQI ${cqi[0]}: ${mod}, code rate ${(cqi[2] / 1024).toFixed(2)}${mod === '256QAM' ? ' (and 256QAM from 22.7 dB)' : ''}.` : 'Below CQI 1: no usable link.'}</p>${eq(`η = min(0.75 · log<sub>2</sub>(1 + 10<sup>${n1(pr.sinr)}/10</sup>), ${SIM.uSimMax.value}) = ${n2(se)} bit/s/Hz<br>R = ${SIM.uSimBw.value} MHz · ${n2(se)} · ${layers} layer${layers > 1 ? 's' : ''} · 0.72${SIM.uSimDl.value < 1 ? ` · ${SIM.uSimDl.value}` : ''} · (1 − ${pr.load.toFixed(2)}) = ${v.speed >= 10 ? v.speed.toFixed(0) : n1(v.speed)} Mbps`)}`, 'mt-s-se', 'speed'),
    step(10, 'Reliability', `<p>The simulated ${n1(pr.rsrp)} dBm is a median; the real value spreads around it with σ = ${n1(sg)} dB ${t.indoor ? 'indoors' : 'outdoors'}. The margin above ${VARIABILITY.threshold} dBm is ${n1(margin)} dB.</p>${eq(`P(one cell) = Φ(${n1(margin)} / ${n1(sg)}) = ${(100 * one).toFixed(1)}%${pr.next && pr.next.site !== pr.server.site && pr.second > -199 ? `<br>with the second cell (${n1(pr.second)} dBm, another mast, ρ = ${VARIABILITY.correlation}): ${(100 * v.reliability).toFixed(1)}%` : ''}`)}`, 'mt-s-rel', 'reliability'),
  ];
  return `<section id="mt-spot"><h2>Your spot, step by step</h2>
    <p class="mt-lede">The spot you clicked, ${km(t.D)} from its serving antenna, ${t.indoor ? 'inside a building' : 'in the street'}, on ${esc(t.band.label)}: how its ${n1(t.rsrp)} dBm comes about, then what that means for quality and speed.</p>
    ${steps.join('')}</section>`;
}
function drawSpot($) {
  const t = ctx.path, pr = ctx.probe;
  if (!t || !pr || !$('mt-s-ant')) return;
  const A = t.antenna;
  // 1. the horizontal pattern with the direction of the spot, and the vertical cut with its angle
  {
    const R = 74, cx = 90, cy = 88, floor = -30, rad = (db) => (R * (Math.max(db, floor) - floor)) / -floor;
    const curve = range(-180, 180, 145).map((a) => { const r = rad(A.omni ? 0 : P.antennaPattern(Math.abs(a), 0, { bwH: A.bwH, am: MODEL.ftb }).a); const th = (a * Math.PI) / 180; return `${(cx + r * Math.sin(th)).toFixed(1)},${(cy - r * Math.cos(th)).toFixed(1)}`; }).join(' ');
    const ph = A.omni ? 0 : ((((Math.atan2(t.x - t.tx.x, -(t.z - t.tx.z)) - t.sector.az) * 180) / Math.PI + 540) % 360) - 180;
    const rr = rad(A.aH), th = (ph * Math.PI) / 180;
    const polar = `<circle class="mt-ring" cx="${cx}" cy="${cy}" r="${R}"/><circle class="mt-ring" cx="${cx}" cy="${cy}" r="${rad(-10)}"/><circle class="mt-ring" cx="${cx}" cy="${cy}" r="${rad(-20)}"/>
      <polygon class="mt-poly" style="stroke:var(--viz-1)" points="${curve}"/><line class="viz-horizon" x1="${cx}" y1="${cy}" x2="${cx + (R + 8) * Math.sin(th)}" y2="${cy - (R + 8) * Math.cos(th)}"/>
      <circle class="viz-dot" cx="${(cx + rr * Math.sin(th)).toFixed(1)}" cy="${(cy - rr * Math.cos(th)).toFixed(1)}" r="4.5" style="fill:var(--viz-ink)"/><text class="viz-tick" x="${cx}" y="10" text-anchor="middle">axis</text>
      <text class="viz-note" x="${cx}" y="${cy + R + 22}" text-anchor="middle">to the spot: ${A.omni ? 'omni' : `${Math.abs(ph).toFixed(0)}° off axis, ${n1(A.aH)} dB`}</text>`;
    const W = 520, H = 190, X = (d) => 30 + ((d + 20) / 60) * (W - 60), Y = (db) => 20 + (-db / 25) * (H - 60);
    let vc = '';
    for (const d of range(-20, 40, 121)) vc += `${X(d).toFixed(1)},${Y(P.antennaPattern(0, d - A.tilt, { bwV: A.bwV, slaV: MODEL.slaV }).a).toFixed(1)} `;
    const vert = `<polyline class="viz-line" style="stroke:var(--viz-1)" points="${vc}"/><line class="viz-axis" x1="30" x2="${W - 30}" y1="${H - 40}" y2="${H - 40}"/>
      <line class="viz-horizon" x1="${X(A.elev)}" x2="${X(A.elev)}" y1="16" y2="${H - 40}"/><circle class="viz-dot" cx="${X(A.elev).toFixed(1)}" cy="${Y(A.aV).toFixed(1)}" r="4.5" style="fill:var(--viz-ink)"/>
      ${[-20, 0, 20, 40].map((d) => `<text class="viz-tick" x="${X(d)}" y="${H - 26}" text-anchor="middle">${fmt(d)}°</text>`).join('')}<text class="viz-label" x="${W - 30}" y="${H - 8}" text-anchor="end">degrees below the horizon</text>${[0, -10, -20].map((db) => `<line class="viz-grid" x1="30" x2="${W - 30}" y1="${Y(db)}" y2="${Y(db)}"/><text class="viz-tick" x="26" y="${Y(db) + 3.5}" text-anchor="end">${fmt(db)} dB</text>`).join('')}
      <text class="viz-note" x="${X(A.elev) + 8}" y="30">to the spot: ${n1(A.elev)}° down, ${n1(A.aV)} dB</text>`;
    $('mt-s-ant').innerHTML = `<div class="mt-pair">${svg(180, 190, polar, 'Horizontal pattern and the direction of the spot')}${svg(W, H, vert, 'Vertical pattern and the angle of the spot')}</div>`;
  }
  profileChart($('mt-s-ter'), t, { w: 720, h: 220, layer: 'terrain' });
  profileChart($('mt-s-bld'), t, { w: 720, h: 220 });
  // 7. the link budget
  waterfall($('mt-s-wf'), [
    { label: 'Reference signal power', value: A.pRE, kind: 'start' }, { label: 'Antenna gain', value: A.gain, kind: 'step' },
    { label: 'Antenna pattern', value: A.a, kind: 'step' }, { label: 'Free space', value: -t.fspl, kind: 'step' },
    { label: 'Terrain', value: -t.terrain.L, kind: 'step' }, { label: 'Buildings', value: -t.Eu, kind: 'step' },
    { label: 'Trees', value: -t.foliage.L, kind: 'step' }, { label: 'Into the building', value: -(t.bel + t.Lin), kind: 'step' },
    ...(Math.abs(t.cal) > 0.05 ? [{ label: 'Drive-test correction', value: t.cal, kind: 'step' }] : []),
    { label: 'RSRP', value: 0, kind: 'total' },
  ], { w: 560, rowH: 24 });
  // 8. the powers that make the SINR
  {
    const L = SIM.uSimLoad.value, Nmw = SIM.uSimNoise.value, S = 10 ** (pr.rsrp / 10), Tt = 10 ** (pr.total / 10), Iw = Math.max(Tt - S, 0) * L;
    const rows = [['Serving cell (RSRP)', pr.rsrp, 'var(--viz-1)'], ...(ctx.cov.params.site !== null ? [] : [[`Other cells at ${ctx.cov.params.load === 'time' ? 'their load' : `${Math.round(L * 100)}% load`}`, 10 * lg(Math.max(Iw, 1e-30)), 'var(--viz-2)'], ['Other cells at full load', pr.iFull, 'var(--viz-mute)']]), ['Noise per resource element', 10 * lg(Nmw), 'var(--viz-ink-2)']];
    const lo = -140, hi = Math.max(-60, ...rows.map((r) => r[1])) + 5, W = 720, H = rows.length * 30 + 30, X = (v) => 200 + ((Math.max(v, lo) - lo) / (hi - lo)) * (W - 260);
    let g = '';
    for (const tk of ticks(lo, hi, 5)) g += `<line class="viz-grid" x1="${X(tk)}" x2="${X(tk)}" y1="4" y2="${H - 22}"/><text class="viz-tick" x="${X(tk)}" y="${H - 8}" text-anchor="middle">${fmt(tk)}</text>`;
    rows.forEach(([name, val, col], i) => { const y = 8 + i * 30; g += `<text class="viz-row" x="0" y="${y + 12}">${esc(name)}</text><rect x="${X(lo)}" y="${y}" width="${Math.max(2, X(val) - X(lo))}" height="16" rx="3" style="fill:${col}"/><text class="viz-val" x="${X(val) + 6}" y="${y + 12}">${n1(val)} dBm</text>`; });
    $('mt-s-int').innerHTML = svg(W, H, g, 'The powers behind the SINR') + `<p class="mt-figsub">dBm per resource element. The SINR is the gap between the first bar and the power sum of the ones below it.</p>`;
  }
  // 9. spectral efficiency with this spot marked
  lineChart($('mt-s-se'), [{ name: 'Used here', slot: 2, pts: range(-10, 30, 161).map((x) => [x, P.shannon(x, { max: SIM.uSimMax.value })]) }],
    { h: 200, x: [-10, 30], y: [0, 8], xLabel: 'SINR, dB', yLabel: 'bit/s/Hz', markers: [{ x: Math.max(-10, Math.min(30, pr.sinr)), y: P.shannon(Math.max(-10, Math.min(30, pr.sinr)), { max: SIM.uSimMax.value }), label: 'this spot' }], readout: (x) => `SINR <b>${x.toFixed(1)} dB</b>: ${P.shannon(x, { max: SIM.uSimMax.value }).toFixed(2)} bit/s/Hz` });
  // 10. the spread around this spot's median
  {
    const sg = t.indoor ? ctx.cov.sigma.in : ctx.cov.sigma.out, med = pr.rsrp, thr = VARIABILITY.threshold;
    const W = 720, H = 170, lo = Math.min(thr, med) - 3.5 * sg, hi = Math.max(thr, med) + 3.5 * sg, X = (v) => 30 + ((v - lo) / (hi - lo)) * (W - 60), pdf = (v) => Math.exp(-0.5 * ((v - med) / sg) ** 2);
    let area = `${X(lo)},${H - 30} `, curve = '';
    for (const x of range(lo, hi, 161)) { const y = H - 30 - pdf(x) * 110; curve += `${X(x).toFixed(1)},${y.toFixed(1)} `; if (x <= thr) area += `${X(x).toFixed(1)},${y.toFixed(1)} `; }
    area += `${X(Math.min(thr, hi))},${H - 30}`;
    $('mt-s-rel').innerHTML = svg(W, H, `<polygon class="mt-fail" points="${area}"/><polyline class="viz-line" style="stroke:var(--viz-1)" points="${curve}"/><line class="viz-axis" x1="30" x2="${W - 30}" y1="${H - 30}" y2="${H - 30}"/><line class="viz-horizon" x1="${X(thr)}" x2="${X(thr)}" y1="16" y2="${H - 30}"/><text class="viz-note" x="${X(thr) - 6}" y="28" text-anchor="end">${thr} dBm</text><text class="viz-note" x="${X(med)}" y="${H - 148}" text-anchor="middle">median ${n1(med)} dBm</text>${ticks(lo, hi, 6).map((v2) => `<text class="viz-tick" x="${X(v2)}" y="${H - 12}" text-anchor="middle">${fmt(v2)}</text>`).join('')}`, 'The spread around the median');
  }
}

// ---------------------------------------------------------------- the process figures
// how the inputs are built: sources → processing → what the GPU reads, with this build's counts
function drawBuild(box) {
  const cov = ctx.cov, C = cov?.cells, S = cov?.surface;
  const cells = C ? C.cells.lte.reduce((a, b) => a + b, 0) + C.cells.nr.reduce((a, b) => a + b, 0) : null;
  const n = (v) => (v === null || v === undefined ? '…' : Math.round(v).toLocaleString('en'));
  const cols = [
    ['Sources', [['OpenCelliD', `${n(cells)} LTE and 5G cells (June 2024)`], ['PLATEAU (MLIT)', '416,709 surveyed buildings'], ['GSI elevation', 'DEM5A laser survey, 5 m'], ['OpenStreetMap', `${n(cov?.world?.treeData?.n)} trees`]]],
    ['Built once (scripts)', [['Cell numbering', 'sectors, carriers, masts'], ['Rasterise', 'heights on a 5 m grid'], ['Resample', '5 m grid, decimetres'], ['Crowns', 'height ≈ 1.6 × radius + 4 m']]],
    ['What the GPU reads', [['Antennas', `${n(C?.sites.length)} masts, ${n(C?.sectors.length)} antennas`], ['Surface', S ? `buildings, ${Math.round(S.plateau * 100)}% surveyed` : 'buildings'], ['Terrain', '2,920 × 2,440 cells'], ['Canopy', 'tree heights, 5 m']]],
  ];
  const W = 720, H = 300, bw = 210, bh = 52, gx = (W - 3 * bw) / 2;
  let g = '';
  cols.forEach(([title, rows], c) => {
    const x = c * (bw + gx);
    g += `<text class="viz-label" x="${x}" y="14">${esc(title)}</text>`;
    rows.forEach(([a, b], r) => {
      const y = 26 + r * (bh + 16);
      g += `<rect class="mt-box" x="${x}" y="${y}" width="${bw}" height="${bh}" rx="8"/><text class="viz-row" x="${x + 12}" y="${y + 21}">${esc(a)}</text><text class="viz-rowsub" x="${x + 12}" y="${y + 38}">${esc(b)}</text>`;
      if (c < 2) g += `<path class="mt-arrow" d="M${x + bw + 4},${y + bh / 2} L${x + bw + gx - 6},${y + bh / 2}"/><path class="mt-arrowhead" d="M${x + bw + gx - 6},${y + bh / 2 - 4} L${x + bw + gx - 1},${y + bh / 2} L${x + bw + gx - 6},${y + bh / 2 + 4} Z"/>`;
    });
  });
  box.innerHTML = svg(W, H, g, 'How the inputs are built');
}

// a street seen across: why diffraction over the roofs and scattering are both needed
function drawStreet(box) {
  const W = 720, H = 250, gy = 210;
  const g = `<line class="viz-axis" x1="0" x2="${W}" y1="${gy}" y2="${gy}"/>
    <path class="viz-building" d="M300,${gy} L300,92 L400,92 L400,${gy} Z"/><path class="viz-building" d="M470,${gy} L470,110 L590,110 L590,${gy} Z"/><path class="viz-building" d="M150,${gy} L150,120 L250,120 L250,${gy} Z"/>
    <line class="viz-mast" x1="40" x2="40" y1="${gy}" y2="40"/><path class="viz-term" d="M35,47 L40,37 L45,47 Z"/><text class="viz-note" x="50" y="40">antenna above the roofs</text>
    <circle class="viz-dot" cx="440" cy="${gy - 6}" r="5" style="fill:var(--viz-ink)"/><text class="viz-note" x="440" y="${gy + 18}" text-anchor="middle">phone in the street</text>
    <path class="mt-path-d" d="M40,40 L400,92 L440,${gy - 8}"/><text class="viz-note" x="250" y="62">over the roof edge, then bent down into the street: E<tspan baseline-shift="sub" font-size="8">b</tspan> (Bullington)</text>
    <path class="mt-path-s" d="M40,40 L470,110 L442,${gy - 10}"/><path class="mt-path-s" d="M40,40 L520,108"/><path class="mt-path-s" d="M520,108 L545,92 M520,108 L548,118 M520,108 L536,132"/>
    <text class="viz-note" x="600" y="104">off facades and roof edges:</text><text class="viz-note" x="600" y="118">reflected and scattered,</text><text class="viz-note" x="600" y="132">E<tspan baseline-shift="sub" font-size="8">s</tspan> (3GPP urban macro)</text>
`;
  box.innerHTML = `<div class="viz-legend"><span><i style="background:var(--viz-1)"></i>Diffracted over the roofs</span><span><i style="background:var(--viz-2)"></i>Reflected and scattered</span></div>` + svg(W, H, g, 'A street seen across');
}

// the computation, from the run on screen: the map in 10 m cells drawn as tiles, and for the clicked spot every
// antenna the GPU looked at, traced in full or skipped by the free-space bound
function drawGpu(box) {
  const cov = ctx.cov, t = ctx.path;
  if (cov?.state !== 'done' || !cov.pixels) { box.innerHTML = '<p class="mt-empty">Run a simulation to see its computation here.</p>'; return; }
  const k = 4, w = Math.floor(cov.W / k), h = Math.floor(cov.H / k);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d'), img = g.createImageData(w, h), cols = MODES[1].colors.map((c) => { const v = parseInt(c.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; });
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const kk = ((j * k + 2) * cov.W + i * k + 2) * 4, r = cov.pixels[kk], o = (j * w + i) * 4;
    if (r < -900) continue;
    let c = 0;
    while (c < 5 && r < MODES[1].edges[c]) c++;
    if (cov.params.site !== null && c === 5) continue;
    img.data.set([...cols[c], 210], o);
  }
  g.putImageData(img, 0, 0);
  const sx = (x) => ((x - cov.map.x0) / 10 / k), sy = (z) => ((z - cov.map.z0) / 10 / k);
  let ov = '';
  for (let x = 0; x < cov.W; x += 96) ov += `<line class="mt-tile" x1="${x / k}" x2="${x / k}" y1="0" y2="${h}"/>`;
  for (let y = 0; y < cov.H; y += 96) ov += `<line class="mt-tile" x1="0" x2="${w}" y1="${y / k}" y2="${y / k}"/>`;
  let info = '';
  if (t) {
    const c = candidatesAt(cov, t.x, t.z);
    if (c) {
      const traced = c.list.filter((q) => q.state === 'traced'), pruned = c.list.filter((q) => q.state === 'pruned'), reach = c.list.filter((q) => q.state === 'reach');
      const bestQ = traced.reduce((a, q) => (q.rsrp > (a?.rsrp ?? -1e9) ? q : a), null);
      const I = cov.index;
      ov += `<rect class="mt-idx" x="${sx(cov.map.x0 + c.cell[0] * I.cell)}" y="${sy(cov.map.z0 + c.cell[1] * I.cell)}" width="${I.cell / 10 / k}" height="${I.cell / 10 / k}"/>`;
      for (const q of pruned) ov += `<line class="mt-cand-p" x1="${sx(c.x)}" y1="${sy(c.z)}" x2="${sx(q.sec.x)}" y2="${sy(q.sec.z)}"/>`;
      for (const q of traced) ov += `<line class="mt-cand-t" x1="${sx(c.x)}" y1="${sy(c.z)}" x2="${sx(q.sec.x)}" y2="${sy(q.sec.z)}"/>`;
      if (bestQ) ov += `<line class="mt-cand-b" x1="${sx(c.x)}" y1="${sy(c.z)}" x2="${sx(bestQ.sec.x)}" y2="${sy(bestQ.sec.z)}"/><circle cx="${sx(bestQ.sec.x)}" cy="${sy(bestQ.sec.z)}" r="2.6" style="fill:var(--viz-2)"/>`;
      ov += `<circle class="viz-dot" cx="${sx(c.x)}" cy="${sy(c.z)}" r="3.5" style="fill:var(--viz-ink)"/>`;
      info = `<p class="mt-figsub">The spot you clicked: its 400 m square lists ${c.list.length} antennas (the 40 nearest, the best by free-space signal, the lone cells within 2.5 km), strongest first. ${reach.length ? `${reach.length} are beyond their band's reach. ` : ''}${pruned.length ? `${pruned.length} stay more than ${MODEL.prune} dB under the best found so far even in free space, so only that bound counts (as interference); ` : `None could be skipped: the free-space bound is optimistic, and in a network this dense even the farther antennas come within ${MODEL.prune} dB of the best in free space, so `}${traced.length} ${traced.length === 1 ? 'is' : 'are'} traced in full (profile, diffraction, scattering, foliage). The best: ${bestQ ? `${n1(bestQ.rsrp)} dBm from ${km(bestQ.D)} away` : '–'} (orange).</p>`;
    }
  }
  box.innerHTML = `<div class="viz-legend"><span><i class="mt-k-tile"></i>Tiles of 96 × 96 cells, a few per frame</span>${t ? '<span><i style="background:var(--viz-ink)"></i>Traced</span><span><i style="background:var(--viz-mute)"></i>Skipped (free-space bound)</span><span><i style="background:var(--viz-2)"></i>Best server</span>' : ''}</div>
    <div class="mt-gpu" style="aspect-ratio:${w}/${h}"><img alt="" src="${cv.toDataURL()}"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${ov}</svg></div>${info || '<p class="mt-figsub">Click a spot on the map to see which antennas its cell considered.</p>'}`;
}

// check it yourself: random cells of the run on screen traced again on the CPU, their best server chosen again
function runCheck(box) {
  const cov = ctx.cov;
  if (cov?.state !== 'done' || !cov.pixels) { box.innerHTML = '<p class="mt-empty">Run a simulation first.</p>'; return; }
  const t0 = performance.now(), diffs = [];
  let tested = 0, sameBest = 0, ties = 0, worst = 0, tries = 0;
  while (tested < 80 && tries < 20000) {
    tries++;
    const i = Math.floor(Math.random() * cov.W), j = Math.floor(Math.random() * cov.H), kk = (j * cov.W + i) * 4;
    if (cov.pixels[kk] < -150) continue;
    const x = cov.map.x0 + (i + 0.5) * 10, z = cov.map.z0 + (j + 0.5) * 10;
    const c = candidatesAt(cov, x, z);
    if (!c) break;
    const traced = c.list.filter((q) => q.state === 'traced');
    const best = traced.reduce((a, q) => (q.rsrp > (a?.rsrp ?? -1e9) ? q : a), null);
    const gpuBest = cov.secs[cov.pixels[kk + 1] % 4096], mine = tracePath(cov, gpuBest, x, z).rsrp;
    diffs.push(Math.abs(mine - cov.pixels[kk]));
    if (best && best.sec === gpuBest) sameBest++;
    else if (best && best.rsrp - mine < 0.05) ties++; // two antennas within rounding of each other
    else worst = Math.max(worst, best ? best.rsrp - mine : 0);
    tested++;
  }
  const bins = [[0.001, '< 0.001'], [0.01, '0.001–0.01'], [0.03, '0.01–0.03'], [0.1, '0.03–0.1'], [1, '0.1–1'], [Infinity, '≥ 1']];
  const counts = bins.map(() => 0);
  for (const d of diffs) counts[bins.findIndex(([b]) => d < b)]++;
  const W = 720, H = 210, m = { l: 90, r: 40 }, X = (v) => m.l + (v / Math.max(...counts, 1)) * (W - m.l - m.r);
  let g = '';
  bins.forEach(([, name], i) => { const y = 8 + i * 30; g += `<text class="viz-row" x="0" y="${y + 12}">${name} dB</text><rect x="${m.l}" y="${y}" width="${Math.max(counts[i] ? 2 : 0, X(counts[i]) - m.l)}" height="16" rx="3" style="fill:var(--viz-1)"/><text class="viz-val" x="${X(counts[i]) + 6}" y="${y + 12}">${counts[i]}</text>`; });
  diffs.sort((a, b) => a - b);
  box.innerHTML = svg(W, H, g, 'GPU against CPU') + `<p class="mt-figsub">${tested} random cells of this run, traced again on the CPU in ${Math.round(performance.now() - t0)} ms: median difference ${diffs[diffs.length >> 1].toFixed(4)} dB, largest ${diffs[diffs.length - 1].toFixed(3)} dB. The CPU, replaying the GPU's loop over the candidate antennas, picks the same best server in ${sameBest} of ${tested}${ties ? `; in ${ties} more, two antennas arrive within 0.05 dB of each other and single and double precision pick a different one of the two` : ''}${tested - sameBest - ties ? `; in ${tested - sameBest - ties} it differs by up to ${worst.toFixed(2)} dB` : ''}.</p>`;
}

// Japanese terms of the trade
const GLOSSARY = [
  ['base station', '基地局', 'きちきょく', 'the site with its antennas'], ['radio wave, signal', '電波', 'でんぱ', ''], ['frequency', '周波数', 'しゅうはすう', 'band: 周波数帯'],
  ['wavelength', '波長', 'はちょう', 'λ = c / f'], ['line of sight', '見通し', 'みとおし', 'LoS: 見通し内'], ['diffraction', '回折', 'かいせつ', 'bending around an edge'],
  ['reflection', '反射', 'はんしゃ', ''], ['scattering', '散乱', 'さんらん', ''], ['blocking, shadowing', '遮蔽', 'しゃへい', ''],
  ['attenuation', '減衰', 'げんすい', ''], ['propagation loss', '伝搬損失', 'でんぱんそんしつ', 'path loss'], ['building entry loss', '建物侵入損失', 'たてものしんにゅうそんしつ', ''],
  ['interference', '干渉', 'かんしょう', ''], ['noise', '雑音', 'ざつおん', ''], ['received power', '受信電力', 'じゅしんでんりょく', 'RSRP'],
  ['transmit power', '送信電力', 'そうしんでんりょく', ''], ['antenna directivity', '指向性', 'しこうせい', 'the antenna pattern'], ['modulation', '変調', 'へんちょう', 'QPSK … 256QAM'],
  ['downlink / uplink', '下り / 上り', 'くだり / のぼり', 'to the phone / from it'], ['out of range', '圏外', 'けんがい', 'no service'],
];
function glossaryHtml() {
  return `<div class="mt-tablewrap"><table class="mt-table mt-gloss"><thead><tr><th>Term</th><th>Japanese</th><th></th></tr></thead><tbody>${GLOSSARY.map(([en, ja, kana, note]) => `<tr><td>${esc(en)}</td><td lang="ja"><ruby>${ja}<rt>${kana}</rt></ruby></td><td>${esc(note)}</td></tr>`).join('')}</tbody></table></div>`;
}
