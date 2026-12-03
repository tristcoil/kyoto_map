// The Japan mode's radio simulation for scripts and the console, without touching the mode's app: importing this
// module installs window.__japan.rf (once the mode has started: window.__japan exists).
//   const area = await window.__japan.rf.buildAt(35.01, 135.735)   // a 16 km area there, built and driven
//   area.cov.start({ op: 0, band: 'b1', area: 'all' })               // then as Kyoto's window.__kyoto.cov
// See src/japan/rf/area.js for the API the interface uses.

import { RfArea, AreaTerrain, AREA } from './area.js';
import { tracePath } from '../../rf/path.js';
import { SIM } from '../../rf/display.js';

export { RfArea, AreaTerrain, AREA };

const api = {
  RfArea, AreaTerrain, AREA, tracePath, SIM, area: null,
  // a new area at (lat, lon) (the previous one disposed), its cells and rasters built; drive: step it every frame
  async buildAt(lat, lon, { size = AREA.size, margin = AREA.margin, drive = true, onProgress = null, float = null } = {}) {
    const J = window.__japan;
    if (!J?.world) throw new Error('the Japan mode has not started');
    api.stop();
    const area = (api.area = new RfArea({ world: J.world, renderer: J.view.renderer, dataBase: J.dataBase || '/japan-data/', centre: [lon, lat], size, margin }));
    await area.build({ onProgress, float });
    if (drive) {
      let last = performance.now();
      const tick = (now) => { if (api.area !== area || area.state === 'disposed') return; area.update(now - last); last = now; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }
    return area;
  },
  stop() { api.area?.dispose(); api.area = null; },
};

if (typeof window !== 'undefined') {
  window.__japan = window.__japan || {};
  window.__japan.rf = api;
}
export default api;
