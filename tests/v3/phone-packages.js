'use strict';
// Run after browser.js on the disposable project.
const {chromium,webkit}=require('playwright-core');
const assert=require('node:assert/strict');
const base=`http://127.0.0.1:${process.env.IGS_TEST_PORT}/`;
const click=(p,name)=>p.getByRole('button',{name,exact:true}).click();
async function login(p,onPhone=false){
  p.setDefaultTimeout(8000);
  await p.goto(base+(onPhone?'login.html?phone=1':'login.html'));
  await p.fill('#username','igs-test');
  await p.fill('#password',process.env.IGS_TEST_PASSWORD);
  await p.click('#loginSubmit');
  await p.waitForURL(onPhone?'**/phone.html':'**/app.html');
}
async function submit(p){
  await p.click('#submit');
  await p.locator('dialog').waitFor({state:'hidden'});
}
async function main(){
  const browser=await chromium.launch({channel:process.env.IGS_CHROME_CHANNEL||undefined});
  let mobile;
  try{
    const office=await browser.newPage({serviceWorkers:'block'});
    await login(office);
    await office.goto(base+'app.html#inventory');
    const code=String(Date.now());
    const field=(name,value)=>office.fill('dialog [name='+name+']',value);
    await office.click('#btn-add-item');
    await field('name','Test packs '+code);
    await office.selectOption('dialog [name=unit]','pack');
    await field('barcode','8'+code);
    await submit(office);
    await office.fill('#search-input',code);
    await office.press('#search-input','Enter');
    await office.locator('#inventory-tbody tr').filter({hasText:code}).getByText('Manage').click();
    await office.selectOption('dialog [name=mode]','map');
    await field('value',code);
    await field('pack','10');
    await submit(office);
    await office.goto(base+'app.html#pos-import');
    const upload=office.locator('#upload');
    await upload.waitFor();
    assert.equal(await upload.locator('input,select').count(),1);
    assert.equal(await upload.locator('input').getAttribute('accept'),'.ttx');
    const bytes=Buffer.from('"PLU Movement Report"\n"Printed On"\t06/01/2026\n"Quantity"\t"Weight"\t"Revenue"\n\t'+code+'\t\tUnit\t\t\t\t\t\t1\t0\t10');
    await upload.locator('input').setInputFiles({name:'test.ttx',mimeType:'text/plain',buffer:bytes});
    const preview=office.waitForRequest('**/api/v3/imports');
    await click(office,'Preview');
    assert.deepEqual(Object.keys((await preview).postDataJSON()).sort(),['content','name']);
    await office.locator('dialog[open]').waitFor();
    await office.click('#dismiss');
    await office.goto(base+'app.html#import');
    await upload.locator('[name=receive]').waitFor();
    assert.equal(await upload.locator('[name=file]').getAttribute('accept'),'.csv');
    console.log('Separate PLU and invoice screens passed');

    mobile=await webkit.launch();
    const phone=await mobile.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
    await login(phone,true);
    async function find(mode,scan){
      if(mode!=='count')await phone.reload();
      await phone.locator('#phone-site-select option').first().waitFor({state:'attached'});
      await phone.click('[data-mode='+mode+']');
      await phone.fill('#phone-search',scan);
      await click(phone,'Find');
      await phone.locator('#phone-item-panel strong').first().waitFor();
    }
    const packs=phone.locator('.phone-form input[name^=pack]');
    await find('count',code);
    await packs.fill('3');
    await phone.fill('.phone-form [name=quantity]','7');
    await phone.getByText('Total 37 pack',{exact:true}).waitFor();
    await click(phone,'Review count');
    await phone.getByText('New balance 37 pack',{exact:true}).waitFor();
    await phone.context().setOffline(true);
    await phone.click('#submit');
    await phone.getByText(/Save not confirmed/).waitFor();
    await phone.context().setOffline(false);
    await click(phone,'Retry save');
    await phone.locator('dialog').waitFor({state:'hidden'});
    await find('discard','8'+code);
    await phone.getByText('37 pack',{exact:true}).waitFor();
    await packs.fill('1');
    await phone.fill('.phone-form [name=reason]','Damaged carton');
    await click(phone,'Review discard');
    await phone.getByText('New balance 27 pack',{exact:true}).waitFor();
    // Lose the response after the server has already committed this discard.
    const ids=[];
    await phone.route('**/api/v3/actions',async route=>{
      ids.push(route.request().postDataJSON().operationId);
      if(ids.length>1)return route.continue();
      const response=await route.fetch();
      assert.equal(response.status(),200);
      await route.abort('failed');
    });
    await phone.click('#submit');
    await phone.getByText(/Save not confirmed/).waitFor();
    await click(phone,'Retry save');
    await phone.locator('dialog').waitFor({state:'hidden'});
    assert.equal(ids.length,2);
    assert.ok(ids[0]&&ids[0]===ids[1]);
    await find('search',code);
    await phone.getByText('27 pack',{exact:true}).waitFor();
    console.log('WebKit carton and loose units, offline retry and lost response after commit passed');
  }finally{await mobile?.close();await browser.close();}
}
main().catch(err=>{console.error(err.message);process.exitCode=1;});
