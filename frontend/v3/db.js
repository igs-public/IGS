'use strict';

(() => {
  const read=async path=>{
    const response=await fetch('/api/v3/'+path,{cache:'no-store'}).catch(()=>{
      throw Error('Cannot reach inventory. Check your connection and try again.');
    });
    const data=await response.json();
    if(!response.ok) throw Error(data.error||'Could not load stock');
    return data;
  };
  const context=window.IGSAuth.ready.then(ok=>ok?read('context'):null);
  Object.assign(window.DB,{
    async getAllSites(){const site=await this.getSiteContext();return site?[site]:[];},
    async getSiteContext(){return (await context)?.site;},
    async getSetting(key){return (await context)?.[key];},
    getInventoryPage:({q,supplier})=>read('offers?'+new URLSearchParams({q,supplier})),
    async importInvoice(rows,invoice){
      const bytes=new TextEncoder().encode(JSON.stringify({invoice,rows}));
      let raw='';
      for(const b of bytes)raw+=String.fromCharCode(b);
      const input={name:'manual.json',content:btoa(raw),supplier:invoice.supplierId,receive:true};
      const post=body=>window.IGSRequest.apiJson('/api/v3/imports',{method:'POST',body:JSON.stringify(body)},{unwrap:false});
      const preview=await post(input);
      if(preview.duplicate)return preview;
      return post({...input,previewKey:preview.previewKey});
    },
    getAllInvoices:()=>read('invoices'),
    getInvoiceLines:id=>read('invoices/'+encodeURIComponent(id)+'/lines'),
    getDashboardSummary:()=>read('dashboard'),
    async lookupItems(q,{exact}={}){
      const data=await read('inventory?'+new URLSearchParams({q,packages:'1',exact:exact?'1':'0'}));
      return data.items.map(item=>({...item,barcode:item.codes}));
    }
  });
  window.getSetting=key=>window.DB.getSetting(key);
  window.formatBarcode=code=>String(code);
})();
