// Entry point: the main menu, or straight into a mode.
//   /                       the main menu
//   /?play=kyoto            the Kyoto model (also any other query: ?cam=…, ?t=…, as the scripts and old links use)
//   /?play=japan[&at=lat,lon[,distance,azimuth,polar]]   any area of Japan, streamed from the offline data
//   /?play=usa[&at=…]       any area of the United States, the same way (src/japan/countries.js)
//   /?play=lab[&s=<id>]     the propagation lab (synthetic scenarios), optionally one scenario
//   /?play=sandbox          the equation sandbox
//   /?play=reference        the model reference (every equation, variable and source)
// Each mode is its own page load, so a mode starts clean and "Menu" is a plain link back to /.

const params = new URLSearchParams(location.search);
const play = params.get('play');
const route = play || ([...params.keys()].length || location.hash.length > 1 ? 'kyoto' : 'menu');
try { localStorage.setItem('kyoto.lastMode', JSON.stringify(route === 'menu' ? JSON.parse(localStorage.getItem('kyoto.lastMode') || '"kyoto"') : route)); } catch { /* storage unavailable */ }

if (route === 'kyoto') {
  await import('./main.js');
} else {
  // the other modes bring their own interface: the Kyoto page's chrome goes
  for (const id of ['side', 'topbar', 'pop-light', 'pop-layers', 'pop-settings', 'railbar', 'mapctl', 'attribution', 'photobar', 'scrim', 'railinfo', 'about', 'tooltip', 'toasts', 'hint', 'labels', 'scene']) document.getElementById(id)?.remove();
  document.body.classList.add('app-lab');
  // the saved choice (the Kyoto model's light, the menu's and the atlas modes' switch), else the system's;
  // ?theme= overrides both
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('kyoto.light') || 'null'); } catch { /* default */ }
  let night = saved != null ? saved === 'night' : matchMedia('(prefers-color-scheme: dark)').matches;
  if (params.get('theme') === 'night' || params.get('theme') === 'day') night = params.get('theme') === 'night';
  document.documentElement.dataset.theme = night ? 'night' : 'day';
  const done = () => document.getElementById('loading')?.remove();
  try {
    if (route === 'menu') await (await import('./menu/menu.js')).start();
    else if (route === 'japan' || route === 'usa') await (await import('./japan/app.js')).start({ at: params.get('at'), country: route });
    else if (route === 'lab') await (await import('./lab/app.js')).start({ scenario: params.get('s') });
    else if (route === 'sandbox') await (await import('./lab/sandbox.js')).start();
    else if (route === 'reference') await (await import('./lab/reference-page.js')).start();
    else location.replace('./');
  } finally { done(); }
}
