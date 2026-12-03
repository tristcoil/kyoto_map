// Worker thread of scripts/japan/build.mjs: builds the blocks it is sent, one at a time.
import { parentPort } from 'node:worker_threads';
import { buildBlock } from './block.mjs';

parentPort.on('message', async (job) => {
  try { parentPort.postMessage({ ok: true, key: job.key, ...(await buildBlock(job)) }); }
  catch (err) { parentPort.postMessage({ ok: false, key: job.key, error: err.stack || String(err) }); }
});
