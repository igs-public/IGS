'use strict';
// npm also runs postinstall for source archives and installed dependencies.
// Only configure a checkout rooted at this project.
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
if (!fs.existsSync(path.join(root, '.git'))) {
  console.log('No IGS checkout here. Skipping local Git hooks.');
} else {
  const cwd = fs.realpathSync(root);
  const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {cwd, encoding:'utf8'}).trim();
  if (fs.realpathSync(gitRoot) !== cwd) throw Error('Unexpected Git root. No hooks installed.');
  execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    ['tools/privacy_guard.py', 'install'], {cwd, stdio:'inherit'});
}
