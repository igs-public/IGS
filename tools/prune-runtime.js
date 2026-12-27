'use strict';
// Strip CI configuration and sample keys from staged dependencies only.
// Keep all license notices and runtime files. Never run against a developer install.
const fs = require('node:fs');
const path = require('node:path');
function prune(dir) {
  for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) prune(file);
    else if (/^\.(coveralls\.ya?ml|travis\.ya?ml|npmrc|codecov\.ya?ml)$/i.test(entry.name) ||
             (path.basename(dir)==='dotenv' && /^README(?:-es)?\.md$/i.test(entry.name))) {
      fs.unlinkSync(file);
    }
  }
}
if (require.main === module) {
  const dir = process.argv[2];
  if (!dir || path.basename(dir)!=='node_modules' || fs.lstatSync(dir).isSymbolicLink())
    throw new Error('Expected staged node_modules');
  prune(dir);
}
module.exports=prune;
