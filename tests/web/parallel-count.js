'use strict';
const assert = require('node:assert/strict');

// Run against the disposable store after the first item has been created.
module.exports = async function parallelCount({ browser, office, baseUrl, phoneWidth, password }) {
  const worker = 'count-operator';
  const status = await office.evaluate(async credentials => {
    const response = await fetch('/api/users', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...credentials, role: 'worker', permissions: [
        'page.inventory', 'page.scan', 'phone.use', 'inventory.read', 'stock.count',
      ] }),
    });
    return response.status;
  }, { username: worker, password });
  assert.equal(status, 201);
  const isolated = await browser.newContext({ viewport: { width: phoneWidth, height: 844 } });
  const first = await office.context().newPage();
  const second = await isolated.newPage();
  try {
    await first.setViewportSize({ width: phoneWidth, height: 844 });
    await first.goto(baseUrl + '/phone.html');
    await second.goto(baseUrl + '/login.html?phone=1');
    await second.fill('#username', worker);
    await second.fill('#password', password);
    await second.click('#loginSubmit');
    const selectMilk = async phone => {
      await phone.click('[data-mode="count"]');
      await phone.fill('#phone-search', 'TRIAL-MILK');
      await phone.locator('.phone-result').filter({ hasText: 'TRIAL-MILK' }).click();
      await phone.getByText('Expected on hand: 4', { exact: true }).waitFor({ timeout: 8000 });
    };
    await Promise.all([first, second].map(selectMilk));
    for (const [phone, count] of [[first, '3'], [second, '2']]) {
      await phone.fill('#phone-count-qty', count);
      await phone.locator('#phone-count-form button[type=submit]').click();
      await phone.getByRole('button', { name: 'Confirm', exact: true }).waitFor();
    }

    // Let the server commit, then lose the reply before the first client receives it.
    const writes = [];
    await first.route('**/api/inventory-operations', async route => {
      writes.push(route.request().postDataJSON().operationId);
      if (writes.length === 1) {
        const response = await route.fetch();
        if (!response.ok()) return route.fulfill({ response });
        return route.abort('failed');
      }
      return route.continue();
    });
    await first.getByRole('button', { name: 'Confirm', exact: true }).click();
    await first.waitForSelector('#phone-count-form', { state: 'hidden', timeout: 8000 });
    assert.equal(writes.length, 2);
    assert.ok(writes[0] && writes[0] === writes[1]);
    const stale = second.waitForResponse(r => r.url().endsWith('/api/inventory-operations'));
    await second.getByRole('button', { name: 'Confirm', exact: true }).click();
    assert.equal((await stale).status(), 409);
    await second.getByText(/Batch changed/).waitFor({ timeout: 4000 });
    assert.equal(await second.inputValue('#phone-count-qty'), '2');
    await second.reload();
    await second.click('[data-mode="count"]');
    await second.fill('#phone-search', 'TRIAL-MILK');
    await second.locator('.phone-result').filter({ hasText: 'TRIAL-MILK' }).click();
    await second.getByText('Expected on hand: 3', { exact: true }).waitFor({ timeout: 8000 });
    await second.goto(baseUrl + '/app.html#inventory');
    await second.waitForSelector('#inventory-table');
    assert.equal(await second.locator('#btn-add-item, #btn-import-trigger').count(), 0);
    return { attempts: writes.length, staleStatus: 409, finalUnits: 3 };
  } finally {
    await first.close();
    await isolated.close();
  }
};
