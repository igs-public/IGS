'use strict';
const fs=require('node:fs');
const path=require('node:path');
const db=require('../v3/store').openStore(':memory:');
const objects=db.prepare("SELECT name,type FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
const edges=new Set();
const sections=[];
for(const {name,type} of objects){
  const keys=db.prepare('SELECT * FROM pragma_foreign_key_list(?)').all(name);
  for(const k of keys)edges.add('  '+name+' -->|'+k.from+'| '+k.table);
  const columns=db.prepare('SELECT * FROM pragma_table_xinfo(?)').all(name);
  sections.push('### '+name+' ('+type+')','','| Column | Type | Key or reference |','| --- | --- | --- |');
  for(const c of columns){
    const key=keys.find(k=>k.from===c.name);
    const notes=[c.pk?'PK '+c.pk:'',key?'→ '+key.table+(key.to?'.'+key.to:''):'',c.hidden?'generated':''].filter(Boolean);
    sections.push('| '+c.name+' | '+(c.type||'expression')+' | '+notes.join(', ')+' |');
  }
  sections.push('');
}
db.close();
const lines=['# IGS database v3','','Regenerate with `node backend/server/scripts/document-v3.js`. See [storage rules](V3-STORAGE.md) for units and source retention.','',
  'Arrows point from each referencing table to its parent. Tables without references appear in the dictionary below.','',
  '```mermaid','flowchart LR',...edges,'```','',...sections];
fs.writeFileSync(path.join(__dirname,'../../../docs/DATABASE-V3.md'),lines.join('\n'));
