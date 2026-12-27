'use strict';

const { Worker } = require('node:worker_threads');
const path = require('node:path');

// Reports can be large. Keep at most one worker and one copy of a report active
// at a time, while allowing other requests to use the server's event loop.
let pending = Promise.resolve();

function runReport(filename, siteId, query, gzip = false) {
  const run = () => new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'reconciliation-worker.js'), {
      workerData: { filename, siteId, query, gzip },
    });
    let settled = false;
    worker.once('message', message => {
      settled = true;
      if (message.error) reject(Object.assign(new Error(message.error), { status: message.status }));
      else resolve(message);
    });
    worker.once('error', error => { settled = true; reject(error); });
    worker.once('exit', code => {
      if (!settled) reject(new Error(`Reconciliation worker exited before responding (code ${code})`));
    });
  });
  const result = pending.then(run);
  pending = result.catch(() => {});
  return result;
}

module.exports = { runReport };
