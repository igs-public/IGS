'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {archive}=require('./backup');

function workspace(router,store){
  const {db}=store;
  const folder=process.env.IGS_AUTO_BACKUP_DIR;
  router.get('/maintenance',(req,res)=>{
    const archives=fs.readdirSync(folder).filter(name=>name.endsWith('.igsbackup')).sort().reverse();
    res.json({archives,version:db.prepare('PRAGMA user_version').get().user_version,
      checked:db.prepare('PRAGMA quick_check').get().quick_check,
      size:db.prepare('SELECT page_count*page_size bytes FROM pragma_page_count,pragma_page_size').get().bytes});
  });
  let saving=false;
  router.post('/backup',async(req,res,next)=>{
    if(saving)return res.status(409).json({error:'Backup already running'});
    saving=true;
    try{
      const bytes=await archive(store,process.env.IGS_BACKUP_PASSWORD);
      const name='manual-'+Date.now()+'.igsbackup';
      const target=path.join(folder,name);
      fs.writeFileSync(target+'.partial',bytes,{flag:'wx',mode:0o600,flush:true});
      fs.renameSync(target+'.partial',target);
      res.json({name});
    }catch(error){next(error);}finally{saving=false;}
  });
  router.get('/offers',(req,res)=>{
    const q=String(req.query.q||'').trim().slice(0,100);
    res.json({items:db.prepare(`SELECT i.id,i.name,s.supplier_sku sku,s.units_per_case caseQty
      FROM supplier_items s JOIN items i ON i.id=s.item_id WHERE s.supplier_id=? AND i.stock_unit<>'lb'
      AND (instr(lower(i.name),lower(?)) OR s.supplier_sku=? OR i.id IN(SELECT item_id FROM item_barcodes WHERE barcode=?))
      ORDER BY i.name LIMIT 25`).all(String(req.query.supplier||''),q,q,q)});
  });
  router.get('/analysis',(req,res)=>res.json(require('./planning').analysis(db,req.query)));
  router.get('/map',(req,res)=>{
    const shelves=db.prepare('SELECT id,name,zone,x,y FROM locations WHERE active=1 ORDER BY name').all();
    const items=db.prepare(`SELECT si.location_id,i.id,i.name,i.stock_unit,coalesce(b.on_hand_quantity,0) quantity
      FROM shelf_items si JOIN items i ON i.id=si.item_id LEFT JOIN stock_balances b ON b.item_id=i.id ORDER BY i.name`).all();
    res.json({shelves,items});
  });
  router.get('/image/:id',(req,res)=>{
    const row=db.prepare('SELECT webp FROM item_images WHERE item_id=?').get(req.params.id);
    if(!row)return res.sendStatus(404);
    res.set('Cache-Control','private, no-store').type('image/webp').send(Buffer.from(row.webp));
  });
  router.post('/image/:id',async(req,res,next)=>{
    try{
      const {content,revision}=req.body;
      const id=Number(req.params.id);
      if(!db.prepare('SELECT 1 FROM items WHERE id=?').get(id))return res.sendStatus(404);
      let bytes;
      if(content!==null){
        if(typeof content!=='string'||content.length>7000000)throw Error('Choose a photo under 5 MiB');
        try{
          bytes=await require('sharp')(Buffer.from(content,'base64'),{limitInputPixels:24000000})
            .rotate().resize(640,640,{fit:'inside',withoutEnlargement:true}).webp({quality:80}).toBuffer();
        }catch{throw Error('Choose a valid image up to 24 megapixels');}
      }
      const old=db.prepare('SELECT revision FROM item_images WHERE item_id=?').get(id);
      if((old?.revision??null)!==revision)return res.status(409).json({error:'Photo changed. Reload inventory.'});
      if(bytes)db.prepare('INSERT OR REPLACE INTO item_images VALUES (?,?,?)').run(id,randomUUID(),bytes);
      else db.prepare('DELETE FROM item_images WHERE item_id=?').run(id);
      res.json({ok:true});
    }catch(error){next(error);}
  });
}
module.exports=workspace;
