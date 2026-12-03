// Runs the parabolic-equation reference (src/lab/pe.js) off the main thread: both ground modes when asked.
import { runSpec, sideRuns } from './pe.js';

self.onmessage = (e) => {
  const { id, spec } = e.data;
  const both = !!spec.flatBase, parts = (both ? 2 : 1) + (spec.side ? 1 : 0);
  const prog = (k) => (p) => self.postMessage({ id, progress: (k + p) / parts });
  const pe = runSpec(spec, prog(0));
  if (both) pe.none = runSpec({ ...spec, groundMode: 'none' }, prog(1));
  if (spec.side) pe.side = sideRuns(spec, prog(parts - 1));
  self.postMessage({ id, result: pe });
};
