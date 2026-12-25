/** Runs one registry tool off the server's event loop. */
import { parentPort, workerData } from 'node:worker_threads';
import { runTool } from '../core/tools.js';

runTool(workerData.name, workerData.args)
  .then(result => parentPort.postMessage({ ok: true, result }))
  .catch(e => parentPort.postMessage({ ok: false, error: e.message }));
