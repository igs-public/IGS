'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { allowedCorsOrigins, createCorsMiddleware } = require('../index');

function runMiddleware(middleware, { origin, method = 'GET' } = {}) {
  const headers = new Map();
  let nextCalled = false;
  let status;
  middleware(
    { method, get: name => name.toLowerCase() === 'origin' ? origin : undefined },
    {
      setHeader: (name, value) => headers.set(name.toLowerCase(), value),
      sendStatus: value => { status = value; },
    },
    () => { nextCalled = true; }
  );
  return { headers, nextCalled, status };
}

test('CORS allow-list accepts exact configured origins only', () => {
  assert.deepEqual([...allowedCorsOrigins('https://web.example.com, https://admin.example.com')], [
    'https://web.example.com', 'https://admin.example.com',
  ]);
  const middleware = createCorsMiddleware(allowedCorsOrigins('https://web.example.com'));
  const allowed = runMiddleware(middleware, { origin: 'https://web.example.com' });
  assert.equal(allowed.nextCalled, true);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://web.example.com');
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
  const blocked = runMiddleware(middleware, { origin: 'https://other.example.com' });
  assert.equal(blocked.nextCalled, true);
  assert.equal(blocked.headers.has('access-control-allow-origin'), false);
});

test('CORS allow-list handles approved preflight requests without reaching routes', () => {
  const middleware = createCorsMiddleware(allowedCorsOrigins('https://web.example.com'));
  const result = runMiddleware(middleware, { origin: 'https://web.example.com', method: 'OPTIONS' });
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 204);
  assert.match(result.headers.get('access-control-allow-methods'), /POST/);
});
