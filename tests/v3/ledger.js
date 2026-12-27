'use strict';
const {openStore} = require('../../backend/server/v3/store');
const {createLedger} = require('../../backend/server/v3/ledger');

function createTrial({weightCode='701', groupCode='702'}={}) {
  const db = openStore(':memory:');
  db.exec(`INSERT INTO suppliers(id,name) VALUES ('A','A'),('Fixture supplier','Fixture supplier');
    INSERT INTO items(name,stock_unit) VALUES ('Bananas','lb');
    INSERT INTO pos_groups(name) VALUES ('12 Pack Pop');
  `);
  if(weightCode) db.prepare("INSERT INTO pos_codes(pos_code,measure,item_id) VALUES (?,'lb',1)").run(weightCode);
  if(groupCode) db.prepare("INSERT INTO pos_codes(pos_code,measure,group_id) VALUES (?,'each',1)").run(groupCode);
  const ledger = createLedger(db);
  return {...ledger,post:file=>ledger.post({...file,receive:true})};
}
module.exports = {createTrial};
