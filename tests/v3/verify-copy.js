'use strict';
// Executed via node -e inside a one-off container. Only open the restored copy.
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const [file,expected]=process.argv.slice(1);
const dir=fs.mkdtempSync('/tmp/recovery-')+'/copy';
require('./v3/backup').restore(fs.readFileSync(file),process.env.IGS_BACKUP_PASSWORD,dir);
const db=new DatabaseSync(dir+'/igs-inventory.sqlite',{readOnly:true});
assert.equal(db.prepare('SELECT count(*) n FROM session').get().n,0);
for(const {item,rounds,quantity,revision} of JSON.parse(expected)){
  const row=db.prepare(`SELECT count(count_entry_id) counts,count(adjustment_id) discards,
    sum(quantity_change) stock,max(id) revision FROM stock_movements WHERE item_id=?`).get(item);
  assert.deepEqual({...row},{counts:rounds,discards:rounds,stock:quantity,revision});
}
db.close();
console.log('Restored ledger matches every final client balance, count and discard total');
