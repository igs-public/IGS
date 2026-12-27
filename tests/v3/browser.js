'use strict';

// Only run against the disposable v3 qualification project.
const {chromium}=require('playwright-core');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const base=`http://127.0.0.1:${process.env.IGS_TEST_PORT}`;

async function main() {
  const api=await fetch(base+'/api/ready').then(r=>r.json());
  assert.equal(api.app_version,require('../../backend/server/package.json').version);
  assert.equal(api.database_version,3);
  const password=process.env.IGS_TEST_PASSWORD;
  const browser=await chromium.launch({channel:process.env.IGS_CHROME_CHANNEL||undefined,headless:true});
  const page=await browser.newPage();
  page.setDefaultTimeout(4500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400&&!r.url().endsWith('/api/auth/me'))errors.push(r.status()+' '+r.url());});
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const wait=text=>page.getByText(text,{exact:true}).first().waitFor();
  const field=(name,value)=>page.locator('dialog [name="'+name+'"]').fill(value);
  const submit=async()=>{
    await page.click('#submit');
    await page.locator('dialog').waitFor({state:'hidden'});
  };
  try {
    await page.goto(base+'/login.html');
    await page.waitForSelector('#loginSubmit:enabled');
    const setup=await page.isVisible('#bootstrapToken');
    if(setup){
      await page.fill('#bootstrapToken',fs.readFileSync(process.env.IGS_V3_TEST_TOKEN,'utf8').trim());
      await page.fill('#displayName','QA');
      await page.fill('#confirmPassword',password);
    }
    await page.fill('#username','igs-test');
    await page.fill('#password',password);
    await page.click('#loginSubmit');
    await page.waitForURL('**/app.html');
    await page.locator('nav.navbar').waitFor();
    await page.locator('#stat-total').getByText(setup?'0':'1',{exact:true}).waitFor();
    await page.click('.navbar-links [href="#inventory"]');
    await page.locator('#btn-add-item').waitFor();
    if(process.argv.includes('--verify')){
      await wait('11 each');
      await wait('2027-01-31');
      console.log('Restart persistence passed');
      return;
    }
    assert(setup,'Browser test needs a fresh test volume');
    await click('Add supplier');
    await field('name','Demo supplier');
    await submit();
    await page.click('[href="#invoices"]');
    await page.click('#inv-tab-import');
    const file={name:'trial.csv',mimeType:'text/csv',buffer:Buffer.from(
      'Invoice_No,Invoice_Delivery_Date,Category,Item_UPC,Item_SKU,Pack,Size,Description,Qty_Shipped,Cust_Cost_Each,Cust_Cost_Extended\n'+
      '01,06/01/2026,1,00007025327143,ABC,6,1 CT,Trial Milk,2,15,30')};
    await page.setInputFiles('[name=file]',file);
    await page.check('[name=receive]');
    await click('Preview');
    await wait('accepted');
    await submit();
    await page.click('#inv-tab-history');
    await page.click('.inv-view-btn');
    await wait('Trial Milk');
    await wait('$30.00');
    await page.click('[href="#inventory"]');
    await wait('12 each');
    await page.check('[data-item]');
    await click('Count selected (1)');
    await page.setViewportSize({width:375,height:760});
    await click('Count location');
    await field('quantity','5');
    await submit();
    await page.getByText('Counted 5 each').first().waitFor();
    await click('Review count');
    await submit();
    await page.setViewportSize({width:1280,height:800});
    await page.click('[href="#inventory"]');
    await wait('5 each');
    await page.click('[href="#orders"]');
    await page.fill('#cases1','2');
    await click('Save draft');
    await click('Mark placed');
    await submit();
    await click('Receive');
    await field('reference','truck-1');
    await field('q1','6');
    await field('e1','2027-01-31');
    await submit();
    await page.getByText(/Order #1 .*partial/).waitFor();
    await page.click('[href="#inventory"]');
    await wait('11 each');
    await wait('2027-01-31');
    await page.click('[href="#reports"]');
    await wait('truck-1');
    await page.click('[href="#reconciliation"]');
    await page.click('#rec-tab-plu');
    await page.locator('#upload').waitFor();
    await page.click('#rec-tab-report');
    await wait('truck-1');
    await page.click('[href="#counts"]');
    await page.getByRole('heading',{name:'Counts'}).waitFor();
    await page.goto(base+'/app.html#settings');
    await page.click('[data-tab=departments]');
    await page.click('#btn-new-department');
    await page.fill('#department-form-code','D');
    await page.fill('#department-form-name','Dairy');
    await page.click('#btn-save-department');
    await wait('Dairy');
    await page.click('.navbar-links [href="#inventory"]');
    await click('Edit');
    await page.selectOption('dialog [name=department]',{label:'Dairy'});
    await submit();
    await page.locator('#inventory-tbody').getByText('Dairy').waitFor();
    await page.setViewportSize({width:375,height:760});
    await page.goto(base+'/phone.html');
    await page.getByRole('heading',{name:'Mobile Inventory'}).waitFor();
    for(const mode of ['count','discard']){
      await page.click('[data-mode='+mode+']');
      await page.fill('#phone-search','7025327143');
      await click('Find');
      await page.locator('#phone-item-panel strong').getByText(mode==='count'?'11 each':'12 each').waitFor();
      await page.fill('.phone-form [name=quantity]',mode==='count'?'12':'1');
      if(mode==='discard')await page.fill('.phone-form [name=reason]','Damaged');
      await click('Review '+mode);
      await submit();
    }
    await page.goto(base+'/app.html');
    await page.locator('#stat-discarded-week').getByText('1',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('Setup, receipt, mobile count, stock and order passed');
  } catch(error) {
    console.error(errors, (await page.locator('body').innerText()).slice(-420));
    throw error;
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
