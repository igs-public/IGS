'use strict';
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const dirs = ['.', 'backend/server'];
if (fs.existsSync('apps/electron/package.json')) dirs.push('apps/electron');
for (const cwd of dirs) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'audit'], {cwd, stdio:'inherit'});
}
