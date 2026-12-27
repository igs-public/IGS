'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');

// Local imports are opt-in. Do not discover files by scanning the checkout.
function fixtures() {
  if (process.env.GITHUB_ACTIONS === 'true') throw Error('Private imports are local only');
  const filename = path.join(root, '.igs-deploy/fixtures.json');
  if (!fs.existsSync(filename)) throw Error('Configure .igs-deploy/fixtures.json first. See docs/TESTING.md');
  const config = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const files = [];
  for (const group of ['invoices', 'cartons', 'movements']) {
    if (!config[group]) continue;
    const dir = path.resolve(root, config[group]);
    const ext = group === 'movements' ? '.ttx' : '.csv';
    const entries = fs.readdirSync(dir, {withFileTypes:true})
      .filter(entry => entry.isFile() && path.extname(entry.name).toLowerCase() === ext);
    assert(entries.length > 0, 'No input files for ' + group);
    for (const {name} of entries) {
      files.push({name, filename:path.join(dir, name), cartons:group === 'cartons'});
    }
  }
  assert(files.length > 0, 'Configure at least one fixture directory');
  function verify(metric, actual) {
    if (Object.hasOwn(config.expected || {}, metric)) assert.equal(actual, config.expected[metric], metric);
  }
  verify('files', files.length);
  const {weightCode, groupCode} = config;
  for (const code of [weightCode, groupCode]) {
    if (code !== undefined) assert(typeof code === 'string' && /^[1-9][0-9]*$/.test(code), 'Invalid fixture PLU');
  }
  return {files, verify, weightCode, groupCode};
}
module.exports = {fixtures};
