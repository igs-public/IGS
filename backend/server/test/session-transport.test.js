'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

// The embedded desktop explicitly requests auto cookies; do not silently change
// the independent Docker/standalone contract or trust arbitrary proxy headers.
for (const [secure, trust, expectCookie, expectSecure] of [
  ['false', 'false', true, false], ['false', 'true', true, false],
  ['true', 'false', false, false], ['true', 'true', true, true],
]) {
  test(`standalone cookie override=${secure} trustProxy=${trust} honors effective HTTPS`, async t => {
    const s = await securityServer(t, { SESSION_COOKIE_SECURE: secure, TRUST_PROXY: trust });
    const response = await s.request('/api/auth/csrf', { headers: { 'x-forwarded-proto': 'https' } });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    assert.equal(Boolean(cookie), expectCookie);
    assert.equal(/; Secure(?:;|$)/i.test(cookie || ''), expectSecure);
    if (cookie) {
      const again = await s.request('/api/auth/csrf', { headers: {
        'x-forwarded-proto': 'https', cookie: cookie.split(';')[0] } });
      assert.equal(again.body.data.token, response.body.data.token, 'session survives the deployment proxy contract');
    }
  });
}
