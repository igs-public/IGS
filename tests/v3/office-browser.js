'use strict';
// Run after browser.js on the disposable test stack only.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const base=`http://127.0.0.1:${process.env.IGS_TEST_PORT}`;
async function run(){
  const browser=await chromium.launch({channel:process.env.IGS_CHROME_CHANNEL||undefined,headless:true});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url());});
  page.setDefaultTimeout(6000);
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const go=hash=>page.goto(base+'/app.html#'+hash);
  const submit=async()=>{
    await page.click('#submit');
    await page.locator('dialog').waitFor({state:'hidden'});
  };
  try{
    await page.goto(base+'/login.html');
    await page.fill('#username','igs-test');
    await page.fill('#password',process.env.IGS_TEST_PASSWORD);
    await page.click('#loginSubmit');
    await page.waitForURL('**/app.html');
    await go('settings');
    for(const tab of ['setup','branding','departments','preferences','printing','updates','users','system','data']){
      await page.click('[data-tab='+tab+']');
      await page.waitForFunction(key=>{
        const el=document.querySelector('#tab-'+key);
        return el.dataset.loaded==='true'||el.querySelector('article')||el.innerText.includes('Could not load');
      },tab);
      assert.doesNotMatch(await page.innerText('#tab-'+tab),/Could not load|Failed to load/i);
    }
    await click('Create verified backup');
    await page.getByText(/Verified manual-/).waitFor();
    await go('map');
    await click('Add shelf');
    await page.fill('dialog [name=name]','Milk shelf');
    await page.fill('dialog [name=zone]','Cooler');
    await submit();
    await go('inventory');
    await click('Shelf');
    await submit();
    await page.getByText('Milk shelf',{exact:true}).first().waitFor();
    await click('Photo');
    await page.setInputFiles('dialog [type=file]','frontend/icons/icon-192.png');
    await submit();
    await page.waitForFunction(()=>document.querySelector('#inventory-tbody img')?.naturalWidth>0);
    await click('Label');
    await page.click('#ql-queue-btn');
    await page.locator('#ql-queue-btn').waitFor({state:'hidden'});
    await go('print');
    await page.locator('#pq-list').getByText(/Trial Milk/).first().waitFor();
    await go('reports');
    await click('Run report');
    await page.locator('#analysis').getByText('Trial Milk').waitFor();
    const download=page.waitForEvent('download');
    await click('Export CSV');
    assert.match((await download).suggestedFilename(),/csv$/);
    await go('invoices');
    await page.click('#inv-tab-create');
    await page.selectOption('#mi-supplier',{label:'Demo supplier'});
    await page.fill('#mi-number','MANUAL-1');
    await page.fill('#mi-search','Milk');
    await page.click('#mi-results button');
    await page.click('#mi-save');
    await page.getByText('MANUAL-1',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('Settings, backup, map, images, label queue, reporting and manual invoices passed');
  }catch(err){
    console.error(errors,(await page.innerText('body')).slice(-520));throw err;
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
