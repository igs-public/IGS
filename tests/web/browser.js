'use strict';

// Browser certification against the Docker-served web client and its real API.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, firefox, webkit } = require('playwright-core');
const engine = process.env.IGS_WEB_CERT_ENGINE || 'chromium';
const engines = { chromium, firefox, webkit };
if (!Object.hasOwn(engines, engine)) throw new Error('Unknown browser engine');
const browserType = engines[engine];
const phoneWidth = Number(process.env.IGS_WEB_CERT_PHONE_WIDTH || 390);
const officeWidth = Number(process.env.IGS_WEB_CERT_OFFICE_WIDTH || 1360);

const args = process.argv.slice(2);
const option = (name, fallback = '') => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] || fallback : fallback;
};
const baseUrl = option('--base', process.env.IGS_WEB_CERT_BASE).replace(/\/$/, '');
const reportPath = option('--report', process.env.IGS_WEB_CERT_REPORT || '');
const evidenceDir = option('--evidence', process.env.IGS_WEB_CERT_EVIDENCE || fs.mkdtempSync(path.join(os.tmpdir(), 'igs-web-cert-')));
const itemCount = Math.max(100, Math.min(100_000, Number(option('--items', process.env.IGS_WEB_CERT_ITEMS || '3000')) || 3000));
const username = process.env.IGS_WEB_CERT_USERNAME || 'web-cert-admin';
const password = process.env.IGS_WEB_CERT_PASSWORD || require('node:crypto').randomUUID();
const bootstrapToken = process.env.IGS_BOOTSTRAP_TOKEN || '';
if (!baseUrl) throw new Error('Pass --base or IGS_WEB_CERT_BASE');
fs.mkdirSync(evidenceDir, { recursive: true });

const report = { engine, phoneWidth, officeWidth, startedAt: new Date().toISOString(), baseUrl, itemCount, checks: [], timings: [], evidenceDir };
const rendererErrors = [];
const failedRequests = [];
const navigationRequests = new Set();
const consoleErrors = [];
const errorResponses = [];
let browser;
let context;
let page;

async function check(name, fn) {
  const start = performance.now();
  try {
    const detail = await fn();
    report.checks.push({ name, status: 'passed', durationMs: Number((performance.now() - start).toFixed(1)), detail });
  } catch (error) {
    report.checks.push({ name, status: 'failed', durationMs: Number((performance.now() - start).toFixed(1)), error: error.message });
    throw error;
  }
}

function items(count) {
  return Array.from({ length: count }, (_, index) => {
    const padded = String(index).padStart(5, '0');
    return { id: `web-cert-item-${padded}`, name: `Web Certification Item ${padded}`,
      sku: `WEB-CERT-${padded}`, barcode: `998800${padded}`, category: index % 2 ? 'Cold' : 'Dry',
      retailPrice: 3.99, costPrice: 1.25, lowStockThreshold: 5, unit: 'ea' };
  });
}

async function waitForApp() {
  try {
    await page.waitForFunction(() => location.pathname !== '/login.html', null, { timeout: 15000 });
  } catch (error) {
    const state = await page.evaluate(async () => {
      let auth;
      try { auth = await (await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })).json(); } catch (err) { auth = { error: err.message }; }
      return { href: location.href, auth, loginError: document.querySelector('#loginError')?.textContent || '' };
    });
    const cookies = (await page.context().cookies()).map(cookie => cookie.name);
    throw new Error(`${error.message}\nApplication handoff state: ${JSON.stringify({ state, cookies })}`);
  }
  await page.waitForSelector('#main-content', { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('#main-content[aria-busy], .page-loading'), null, { timeout: 30000 });
}

async function login() {
  await page.waitForSelector('#loginForm', { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector('#loginSubmit')?.disabled);
  const needsSetup = await page.evaluate(async () => {
    const response = await fetch('/api/auth/setup-status', { credentials: 'same-origin', cache: 'no-store' });
    const body = await response.json();
    return Boolean(body.setupRequired);
  });
  await page.fill('#username', username);
  await page.fill('#password', password);
  if (needsSetup) {
    await page.fill('#confirmPassword', password);
    await page.fill('#displayName', 'Web Certification Admin');
    if (bootstrapToken) await page.fill('#bootstrapToken', bootstrapToken);
  }
  const endpoint = needsSetup ? '/api/auth/setup' : '/api/auth/login';
  const submitted = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === 'POST');
  await page.click('#loginSubmit');
  const response = await submitted;
  if (!response.ok()) throw new Error(`${endpoint} failed (${response.status()}): ${await response.text()}`);
  await waitForApp();
}

async function navigate(hash) {
  await page.evaluate(value => { location.hash = `#${value}`; }, hash);
  await page.waitForFunction(value => location.hash === `#${value}` && document.querySelector('#main-content')?.textContent.trim() && !document.querySelector('#main-content[aria-busy], .page-loading, .page-load-error'), hash, { timeout: 35000 });
}

async function seed(pageToUse, count) {
  const rows = items(count);
  const start = performance.now();
  const saved = await pageToUse.evaluate(async ({ rows }) => {
    let total = 0;
    for (let i = 0; i < rows.length; i += 1000) total += (await window.DB.addItemBulk(rows.slice(i, i + 1000))).length;
    const departments = await window.DB.getAllDepartments();
    if (!departments.some(department => department.code === '900')) await window.DB.addDepartment({ code: '900', name: 'Dry' });
    if (!departments.some(department => department.code === '901')) await window.DB.addDepartment({ code: '901', name: 'Cold' });
    window.ItemCache.invalidate();
    return total;
  }, { rows });
  report.timings.push({ name: 'seed-items-through-web-client', items: count, durationMs: Number((performance.now() - start).toFixed(1)) });
  return saved;
}

async function main() {
  try {
    const executablePath = process.env.IGS_WEB_CERT_BROWSER || (engine !== 'chromium' ? undefined : process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');
    browser = await browserType.launch({ executablePath, headless: true });
    report.browserVersion = browser.version();
    // Installation diagnostics require the Chrome DevTools Protocol.
    if (engine === 'chromium') await check('installable desktop and phone entry points with online-only inventory', async () => {
      // Chrome disables installation in incognito. An empty path uses a disposable profile.
      const probe = await chromium.launchPersistentContext('', { executablePath, headless: true });
      try {
        const tab = await probe.newPage();
        const cdp = await probe.newCDPSession(tab);
        for (const name of ['app', 'phone']) {
          await tab.goto(baseUrl + '/' + name + '.html');
          await tab.waitForSelector('#loginForm');
          await tab.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 10000 });
          const manifest = await tab.evaluate(async () => {
            const response = await fetch(document.querySelector('link[rel="manifest"]').href);
            return { type: response.headers.get('Content-Type'), body: await response.json() };
          });
          assert.match(manifest.type, /application\/manifest\+json/);
          assert.equal(manifest.body.start_url, '/' + name + '.html');
          assert.equal(manifest.body.id, manifest.body.start_url);
          assert.equal(manifest.body.display, 'standalone');
          for (const icon of manifest.body.icons) {
            assert.equal((await probe.request.get(baseUrl + icon.src)).status(), 200);
          }
          assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, []);
        }
        await probe.setOffline(true);
        await tab.goto(baseUrl + '/phone.html?offline-check=1');
        assert.match(await tab.locator('h1').innerText(), /server unavailable/);
        assert.equal(await tab.evaluate(() => fetch('/api/health').then(() => true, () => false)), false);
        assert.deepEqual(await tab.evaluate(() => caches.keys()), []);
        await probe.setOffline(false);
        await tab.getByText('Try again').click();
        await tab.waitForSelector('#loginForm');
        assert.match(tab.url(), /phone=1/);
      } finally { await probe.close(); }
    });
    context = await browser.newContext({
      // WebKit service workers bypass the route interception used to simulate outages.
      serviceWorkers: engine === 'webkit' ? 'block' : 'allow',
      viewport: { width: officeWidth, height: 900 },
    });
    page = await context.newPage();
    await page.goto(`${baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
    page.on('pageerror', error => rendererErrors.push(error.message));
    const loadedLogos = new Set();
    page.on('requestfinished', request => {
      if (new URL(request.url()).pathname === '/api/branding/logo') loadedLogos.add(request.url());
    });
    page.on('requestfailed', request => {
      const url = request.url();
      const error = request.failure()?.errorText || '';
      const stream = new URL(url).pathname === '/api/inventory-events';
      const cancelled = ['net::ERR_ABORTED', 'cancelled', 'NS_BINDING_ABORTED', 'NS_ERROR_ABORT'].includes(error);
      failedRequests.push({ url, error, expectedNavigationAbort: cancelled && (navigationRequests.has(request) || stream) });
    });
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('response', response => {
      if (response.status() >= 400) errorResponses.push({ status: response.status(), method: response.request().method(), url: response.url() });
    });

    await check('frontend security headers and session cookie attributes', async () => {
      const response = await context.request.get(`${baseUrl}/login.html`);
      const headers = response.headers();
      assert.equal(headers['x-content-type-options'], 'nosniff');
      assert.equal(headers['x-frame-options'], 'SAMEORIGIN');
      assert.match(headers['content-security-policy'] || '', /object-src 'none'/);
      assert.match(headers['content-security-policy'] || '', /frame-ancestors 'self'/);
      // Login already obtains a session. A competing token request can replace its cookie.
      await page.waitForFunction(() => document.querySelector('#loginSubmit')?.disabled === false);
      const cookie = (await context.cookies()).find(row => row.name === 'connect.sid');
      assert.ok(cookie?.httpOnly);
      assert.equal(cookie.sameSite, 'Lax');
      assert.ok(!(await page.evaluate(() => document.cookie)).includes('connect.sid'));
    });
    await check('login page and first administrator setup', async () => { await login(); return { url: page.url() }; });
    await check('inline department creation keeps the item draft and selects the new department', async () => {
      await navigate('inventory');
      await page.click('#btn-add-item');
      await page.fill('#field-name', 'Trial Milk');
      await page.fill('#field-sku', 'TRIAL-MILK');
      await page.fill('#field-quantity', '4');
      await page.click('#new-department');
      await page.click('#save-department');
      await page.waitForSelector('#department-error');
      await page.fill('#new-department-code', '001');
      await page.fill('#new-department-name', 'Test Drinks');
      await page.click('#save-department');
      await page.waitForSelector('#department-editor', { state: 'hidden' });
      assert.equal(await page.locator('#field-name').inputValue(), 'Trial Milk');
      assert.equal(await page.locator('#field-department option:checked').textContent(), '001 - Test Drinks');
      await page.click('#item-form button[type=submit]');
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      await page.locator('#inventory-tbody').getByText('Trial Milk', { exact: true }).waitFor();
    });
    await check('inventory CSV receives opening stock and exports the correct cost and threshold', async () => {
      const csv = 'Name,SKU,Barcode,Department Code,Supplier,Qty,LowStockAt,RetailPrice,CostPrice,Notes\n' +
        '"Apple, juice",TRIAL-JUICE,4006381333931,001,,12,0,2.50,1.50,"Shelf 2"';
      await page.setInputFiles('#btn-import', { name: 'stock.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
      const row = page.locator('#inventory-tbody tr').filter({ hasText: 'TRIAL-JUICE' });
      await row.waitFor({ timeout: 8000 });
      assert.match(await row.locator('td').nth(4).innerText(), /^12/);
      const download = page.waitForEvent('download');
      await page.click('#btn-export');
      const text = fs.readFileSync(await (await download).path(), 'utf8');
      assert.match(text, /"Apple, juice","TRIAL-JUICE".*"12","0","2.5","1.5"/);
    });
    if (engine === 'chromium') await check('queue a label, decode its barcode and generate a PDF', async () => {
      await page.locator('#inventory-tbody').getByText('Apple, juice', { exact: true }).click();
      await page.click('#detail-btn-label');
      await page.click('#ql-queue-btn');
      await page.waitForSelector('#ql-queue-btn', { state: 'hidden' });
      await navigate('print');
      await page.click('#pq-btn-print-all');
      const frame = page.frameLocator('#igs-print-iframe');
      await frame.locator('.pq-label-cell svg').first().waitFor({ state: 'attached', timeout: 8000 });
      const html = await frame.locator('html').evaluate(el => el.outerHTML);
      const proof = await context.newPage();
      try {
        await proof.setContent(html);
        await proof.locator('.pq-label-cell').getByText('Apple, juice', { exact: true }).waitFor();
        assert.match(await proof.locator('.pq-label-cell').innerText(), /2[.]50/);
        const pdf = await proof.pdf({ path: path.join(evidenceDir, 'label.pdf'), format: 'A4', printBackground: true });
        assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
        const svg = await proof.locator('.pq-label-cell svg').first().evaluate(el => new XMLSerializer().serializeToString(el));
        const code = await page.evaluate(async xml => {
          const lib = await window.IGSScannerLoaders.createApi().loadZxing();
          const image = new Image();
          image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = 1024; canvas.height = 160;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(image, 32, 0, 960, 160);
          return new lib.BrowserMultiFormatReader().decodeFromCanvas(canvas).getText();
        }, svg);
        assert.equal(code, '4006381333931');
        return { code, pdfBytes: pdf.length };
      } finally { await proof.close(); }
    });
    if (engine === 'chromium') await check('two phone sessions recover a lost save response and reject a stale count', () =>
      require('./parallel-count')({ browser, office: page, baseUrl, phoneWidth, password }));
    await check('runtime branding persists through the deployed web client', async () => {
      await navigate('settings');
      await page.locator('.settings-tab[data-tab="branding"]').click();
      await page.waitForSelector('#branding-card', { state: 'visible' });
      await page.fill('#branding-display-name', 'Web Certification Market');
      await page.setInputFiles('#branding-logo-file', {
        name: 'web-cert-brand.png',
        mimeType: 'image/png',
        buffer: fs.readFileSync(path.resolve(__dirname, '../../frontend/icons/icon-192.png')),
      });
      await page.click('#btn-save-branding');
      await page.waitForFunction(() => window.IGSBranding?.get?.().displayName === 'Web Certification Market');
      await page.waitForFunction(() => Boolean(window.IGSBranding?.get?.().logoUrl));
      await page.waitForFunction(() => document.querySelector('[data-navbar-brand-logo]')?.alt === 'Web Certification Market');
      await page.waitForFunction(() => document.getElementById('app-footer')?.textContent.includes('Web Certification Market'));
      const branding = await page.evaluate(async () => (await (await fetch('/api/branding')).json()).data);
      assert.equal(branding.displayName, 'Web Certification Market');
      assert.match(branding.logoUrl, /^\/api\/branding\/logo\?v=/);
      assert.match(await page.locator('[data-navbar-brand-logo]').getAttribute('src'), /\/api\/branding\/logo/);
      await page.waitForFunction(() => {
        const logo = document.querySelector('[data-navbar-brand-logo]');
        return logo?.complete && logo.naturalWidth > 0;
      });
      await page.screenshot({ path: path.join(evidenceDir, 'branding.png'), fullPage: true });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.IGSBranding?.get?.().displayName === 'Web Certification Market');
      await page.waitForFunction(() => document.querySelector('[data-navbar-brand-logo]')?.alt === 'Web Certification Market');
      await page.waitForFunction(() => {
        const logo = document.querySelector('[data-navbar-brand-logo]');
        return logo?.complete && logo.naturalWidth > 0;
      });
      await navigate('settings');
      return { displayName: branding.displayName, logo: Boolean(branding.logoUrl) };
    });
    await check(`seed ${itemCount.toLocaleString()} items through the web client`, async () => {
      const saved = await seed(page, itemCount);
      assert.equal(saved, itemCount); return { saved };
    });
    await check('all primary web pages render through the proxy', async () => {
      const routes = ['dashboard', 'inventory', 'reports', 'activity', 'print', 'map', 'invoices', 'reconciliation', 'orders', 'settings', 'receive', 'count', 'discard-entry', 'discards', 'consumption', 'pos-import'];
      const timings = {};
      for (const route of routes) {
        const start = performance.now();
        await navigate(route);
        const text = await page.locator('#main-content').textContent();
        assert.doesNotMatch(text, /Page not found|Could not load|Error loading/i);
        timings[route] = Number((performance.now() - start).toFixed(1));
      }
      await page.screenshot({ path: path.join(evidenceDir, 'all-pages-last.png'), fullPage: true });
      return timings;
    });
    await check('slow page shows loading state and late page cannot overwrite navigation', async () => {
      await navigate('dashboard');
      await page.evaluate(() => window.ItemCache.invalidate());
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      await page.route('**/api/items/inventory-page?*', async route => { navigationRequests.add(route.request()); await gate; await route.continue(); });
      try {
        await page.evaluate(() => { location.hash = '#inventory'; });
        await page.waitForSelector('.page-loading:not([hidden])', { timeout: 10000 });
        assert.equal(await page.locator('#main-content').isVisible(), false);
        await page.screenshot({ path: path.join(evidenceDir, 'slow-page-loading.png') });
        await page.evaluate(() => { location.hash = '#activity'; });
        release();
        await navigate('activity');
      } finally {
        release?.();
        await page.unrouteAll({ behavior: 'wait' });
      }
    });
    await check('inventory create and edit persist through UI', async () => {
      await navigate('inventory');
      await page.click('#btn-add-item');
      await page.fill('#field-name', 'Web Certification UI Item');
      await page.fill('#field-sku', 'WEB-CERT-UI-1');
      const dryDepartmentId = await page.evaluate(async () => (await window.DB.getAllDepartments()).find(department => department.code === '900')?.id);
      await page.selectOption('#field-department', dryDepartmentId);
      await page.fill('#field-price', '4.25');
      await page.fill('#field-quantity', '12');
      await page.locator('#item-form button[type="submit"]').click();
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      await page.fill('#search-input', 'WEB-CERT-UI-1');
      const row = page.locator('#inventory-tbody tr.inv-row-clickable').filter({ hasText: 'WEB-CERT-UI-1' }).first();
      await row.locator('.btn-edit').click();
      await page.fill('#field-notes', 'Edited through deployed web client');
      await page.locator('#item-form button[type="submit"]').click();
      await page.waitForSelector('#modal-overlay', { state: 'hidden' });
      const item = await page.evaluate(async () => (await window.DB.getAllItems({ full: true })).find(row => row.sku === 'WEB-CERT-UI-1'));
      assert.equal(item.notes, 'Edited through deployed web client');
      assert.equal(item.retailPrice, 4.25);
      return { itemId: item.id };
    });
    await check('mobile phone page search, count, discard, and desktop-visible state', async () => {
      const item = await page.evaluate(async () => (await window.DB.getAllItems({ full: true })).find(row => row.sku === 'WEB-CERT-UI-1'));
      const batch = await page.evaluate(async id => (await window.DB.getBatchesByItem(id))[0], item.id);
      await page.fill('#search-input', 'WEB-CERT-UI-1');
      const displayedQuantity = page.locator('#inventory-tbody tr.inv-row-clickable').filter({ hasText: 'WEB-CERT-UI-1' }).locator('td').nth(4);
      const expectStock = qty => displayedQuantity.filter({ hasText: new RegExp('^' + qty + '(?: |$)') }).waitFor({ timeout: 8000 });
      await expectStock(12);
      const phone = await page.context().newPage();
      try {
        await phone.setViewportSize({ width: phoneWidth, height: 844 });
        const initialized = phone.waitForResponse(response => new URL(response.url()).pathname === '/api/health');
        await phone.goto(`${baseUrl}/phone.html`, { waitUntil: 'domcontentloaded' });
        await initialized;
        await phone.waitForFunction(async () => (await window.DB.getAllItems()).some(item => item.sku === 'WEB-CERT-UI-1'), null, { timeout: 30000 });
        await phone.click('[data-mode="count"]');
        await phone.fill('#phone-search', 'WEB-CERT-UI-1');
        await phone.locator('.phone-result').filter({ hasText: 'WEB-CERT-UI-1' }).click();
        await phone.waitForSelector('#phone-count-form');
        const fits = await phone.locator('.phone-topbar').evaluate(header => {
          const title = header.querySelector('h1');
          const site = header.querySelector('select');
          const back = header.querySelector('button');
          const rect = title.getBoundingClientRect();
          return title.scrollWidth <= title.clientWidth &&
            rect.left >= back.getBoundingClientRect().right &&
            rect.right <= site.getBoundingClientRect().left &&
            header.scrollWidth <= header.clientWidth;
        });
        assert.ok(fits, 'Phone title must fit between the back button and site selector');
        await phone.selectOption('#phone-count-batch', batch.id);
        await phone.fill('#phone-count-qty', '9');
        await phone.locator('#phone-count-form button[type="submit"]').click();
        await phone.getByRole('button', { name: 'Confirm', exact: true }).click();
        await phone.waitForSelector('#phone-count-form', { state: 'hidden' });
        await phone.screenshot({ path: path.join(evidenceDir, 'phone-count.png'), fullPage: true });
        const counted = await page.evaluate(async id => (await window.DB.getBatchesByItem(id))[0].remaining, item.id);
        assert.equal(counted, 9);
        await expectStock(9);
        await phone.click('#phone-back-button');
        await phone.click('[data-mode="discard"]');
        await phone.fill('#phone-search', 'WEB-CERT-UI-1');
        await phone.locator('.phone-result').filter({ hasText: 'WEB-CERT-UI-1' }).click();
        await phone.waitForSelector('#phone-discard-form');
        await phone.selectOption('#phone-discard-batch', batch.id);
        await phone.fill('#phone-discard-qty', '1');
        await phone.selectOption('#phone-discard-reason', 'Damaged');
        await phone.locator('#phone-discard-form button[type="submit"]').click();
        await phone.getByRole('button', { name: 'Confirm', exact: true }).click();
        await phone.waitForSelector('#phone-discard-form', { state: 'hidden' });
        await phone.screenshot({ path: path.join(evidenceDir, 'phone-discard.png'), fullPage: true });
      } finally { await phone.close(); }
      const remaining = await page.evaluate(async id => (await window.DB.getBatchesByItem(id))[0].remaining, item.id);
      assert.equal(remaining, 8);
      await expectStock(8);
    });
    await check('stored HTML is rendered as text in inventory and phone results', async () => {
      const malicious = '<img src=x onerror="window.__igsXssProbe=1">';
      await page.evaluate(async name => {
        await window.DB.addItem({ id: 'web-security-probe', name, sku: 'WEB-SECURITY-PROBE', category: name });
        window.ItemCache.invalidate();
      }, malicious);
      await navigate('dashboard');
      await navigate('inventory');
      await page.fill('#search-input', 'WEB-SECURITY-PROBE');
      const row = page.locator('#inventory-tbody tr.inv-row-clickable').filter({ hasText: 'WEB-SECURITY-PROBE' });
      await row.waitFor();
      assert.ok((await row.textContent()).includes(malicious));
      assert.equal(await row.locator('img').count(), 0);
      assert.equal(await page.evaluate(() => window.__igsXssProbe), undefined);
      const phone = await context.newPage();
      try {
        const initialized = phone.waitForResponse(response => new URL(response.url()).pathname === '/api/health');
        await phone.goto(`${baseUrl}/phone.html`, { waitUntil: 'domcontentloaded' });
        await initialized;
        await phone.click('[data-mode="search"]');
        await phone.fill('#phone-search', 'WEB-SECURITY-PROBE');
        await phone.locator('.phone-result').filter({ hasText: 'WEB-SECURITY-PROBE' }).click();
        const detail = phone.locator('#phone-item-panel');
        await detail.locator('h2').waitFor();
        assert.equal(await detail.locator('h2').textContent(), malicious);
        assert.equal(await detail.locator('img').count(), 0);
        assert.equal(await phone.evaluate(() => window.__igsXssProbe), undefined);
      } finally { await phone.close(); }
    });
    await check('authenticated API latency with five concurrent readers', async () => {
      const samples = await page.evaluate(async pageCount => {
        const timings = [];
        await Promise.all(Array.from({ length: 5 }, async () => {
          for (let i = 0; i < 10; i++) {
            const start = performance.now();
            const response = await fetch('/api/items?view=list&limit=100&offset=' + ((i % pageCount) * 100), { cache: 'no-store' });
            if (!response.ok) throw new Error(`Read failed: ${response.status}`);
            const body = await response.json();
            if (!Array.isArray(body.data) || body.data.length !== 100) throw new Error('Incomplete read');
            timings.push(performance.now() - start);
          }
        }));
        return timings.sort((a, b) => a - b);
      }, Math.floor(itemCount / 100));
      const round = value => Number(value.toFixed(1));
      const result = { samples: samples.length, concurrency: 5, p50Ms: round(samples[24]), p95Ms: round(samples[47]), maxMs: round(samples[49]) };
      report.timings.push({ name: 'concurrent-api-reads', ...result });
      return result;
    });
    await check('phone mode selection survives a slow initial settings load', async () => {
      const phone = await context.newPage();
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      let markDelayed;
      const loadStarted = new Promise(resolve => { markDelayed = resolve; });
      let delayed = false;
      await phone.route('**/api/settings', async route => {
        if (!delayed) { delayed = true; markDelayed(); await gate; }
        await route.continue();
      });
      try {
        const initialized = phone.waitForResponse(response => new URL(response.url()).pathname === '/api/health');
        await phone.goto(`${baseUrl}/phone.html`, { waitUntil: 'domcontentloaded' });
        await Promise.race([loadStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('Initial settings request not observed')), 10000))]);
        await phone.click('[data-mode="count"]');
        await phone.locator('.phone-scan-panel').waitFor();
        assert.ok(delayed, 'Initial settings load was not delayed');
        release();
        await initialized;
        assert.equal(await phone.locator('#phone-mode-title').textContent(), 'Count');
        assert.ok(await phone.locator('.phone-scan-panel').isVisible());
      } finally { release(); await phone.close(); }
    });
    await check('phone camera fallback and connection loss/restoration', async () => {
      const phone = await context.newPage();
      const errors = [];
      phone.on('pageerror', error => errors.push(error.message));
      try {
        await phone.setViewportSize({ width: phoneWidth, height: 844 });
        await phone.addInitScript(() => Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true }));
        const initialized = phone.waitForResponse(response => new URL(response.url()).pathname === '/api/health');
        await phone.goto(`${baseUrl}/phone.html`, { waitUntil: 'domcontentloaded' });
        await initialized;
        await phone.click('[data-mode="search"]');
        await phone.click('#phone-scan-toggle');
        await phone.getByText('Camera scanner unavailable', { exact: true }).waitFor();
        await phone.fill('#phone-search', 'WEB-CERT-UI-1');
        await phone.locator('.phone-result').filter({ hasText: 'WEB-CERT-UI-1' }).click();
        await phone.locator('#phone-item-panel h2').waitFor();
        await phone.route('**/api/health', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false}' }));
        await phone.getByText('Connection to the IGS server was lost.', { exact: true }).waitFor({ timeout: 12000 });
        assert.equal(await phone.locator('#phone-connection').getAttribute('data-state'), 'offline');
        await phone.screenshot({ path: path.join(evidenceDir, 'phone-disconnected.png'), fullPage: true });
        await phone.unroute('**/api/health');
        await phone.getByText('Connection to the IGS server restored.', { exact: true }).waitFor({ timeout: 12000 });
        assert.equal(await phone.locator('#phone-connection').getAttribute('data-state'), 'online');
        await phone.screenshot({ path: path.join(evidenceDir, 'phone-restored.png'), fullPage: true });
        assert.deepEqual(errors, []);
        return { cameraUnavailableFallback: 'passed', simulatedHealthOutage: 'recovered', rendererErrors: errors };
      } finally { await phone.close(); }
    });
    await check('logout redirects, a new login restores the browser session', async () => {
      await page.locator('.navbar-profile__button').click();
      await page.locator('.navbar-profile__logout').click();
      await page.waitForURL(/\/login\.html/, { timeout: 15000 });
      await login();
      await navigate('inventory');
      assert.match(await page.locator('#main-content').textContent(), /Inventory/);
    });
    if (args.includes('--disposable-restore')) await check('encrypted export and restore through Settings', async () => {
      assert.equal(new URL(baseUrl).hostname, '127.0.0.1');
      await navigate('settings');
      await page.click('.settings-tab[data-tab="system"]');
      await page.locator('#security-status').getByText('Automatic backups').waitFor();
      await page.click('.settings-tab[data-tab="data"]');
      await page.click('#check-db');
      await page.locator('#maintenance-result').getByText(/Optimization complete/).waitFor({ timeout: 10000 });
      await page.click('#btn-export-data');
      await page.click('#export-fmt-archive');
      const confirm = page.getByRole('button', { name: 'Confirm', exact: true });
      await confirm.click();
      const enterPassword = async () => {
        await page.fill('#backup-password', 'disposable-web-recovery');
        await page.click('#backup-password-ok');
      };
      const download = page.waitForEvent('download');
      await enterPassword();
      await enterPassword();
      const file = await download;
      assert.match(file.suggestedFilename(), /\.igsbackup$/);
      const input = page.locator('#import-file-input');
      assert.ok((await input.getAttribute('accept')).split(',').includes('.igsbackup'));
      await input.setInputFiles({
        name: file.suggestedFilename(), mimeType: 'application/octet-stream',
        buffer: fs.readFileSync(await file.path()),
      });
      await confirm.click();
      const restored = page.waitForResponse(response => response.url().endsWith('/api/backup/restore-archive'));
      await enterPassword();
      assert.equal((await restored).status(), 200);
      await page.waitForURL(/\/login\.html/);
      await login();
      const remaining = await page.evaluate(async () => {
        const item = (await window.DB.getAllItems()).find(row => row.sku === 'WEB-CERT-UI-1');
        return (await window.DB.getBatchesByItem(item.id))[0].remaining;
      });
      assert.equal(remaining, 8);
    });
    await check('no renderer failures or failed requests', () => {
      assert.deepEqual(rendererErrors, []);
      // Firefox can cancel a duplicate icon fetch. Require the same versioned URL
      // to have completed and the branding check above to have decoded the logo.
      for (const request of failedRequests) {
        if (engine === 'firefox' && request.error === 'NS_BINDING_ABORTED' && loadedLogos.has(request.url)) {
          request.expectedNavigationAbort = true;
        }
      }
      assert.deepEqual(failedRequests.filter(request => !request.expectedNavigationAbort), []);
      assert.deepEqual(consoleErrors, []);
      assert.deepEqual(errorResponses, []);
      return { rendererErrors, failedRequests, consoleErrors, errorResponses };
    });
    report.outcome = 'passed';
  } catch (error) {
    report.outcome = 'failed';
    report.error = error.message;
    await page?.screenshot({ path: path.join(evidenceDir, 'failure.png'), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    report.finishedAt = new Date().toISOString();
    report.rendererErrors = rendererErrors;
    report.failedRequests = failedRequests;
    report.consoleErrors = consoleErrors;
    report.errorResponses = errorResponses;
    if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(evidenceDir, 'report.json'), JSON.stringify(report, null, 2));
    await browser?.close().catch(() => {});
    console.log(JSON.stringify({ outcome: report.outcome, checks: report.checks.length, timings: report.timings, evidenceDir, reportPath }, null, 2));
  }
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
