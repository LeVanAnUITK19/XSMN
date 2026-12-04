import test from 'node:test';
import assert from 'node:assert/strict';

const {
  isAuthorizedProductionRedisBypass,
  createProductionRedisBypassMiddleware,
} = await import('../src/config/productionBenchmarkAuth.js');

const authorizedConfig = {
  enabled: true,
  staging: false,
  allowedHosts: new Set(['xsmn-5jbi.onrender.com']),
  token: 'test-only-benchmark-token',
};

function request(overrides = {}) {
  const headers = {
    authorization: 'Bearer test-only-benchmark-token',
    'x-benchmark-redis-bypass': 'true',
    ...overrides.headers,
  };
  return {
    method: 'GET',
    hostname: 'xsmn-5jbi.onrender.com',
    originalUrl: '/api/results?page=1&limit=5',
    headers,
    get(name) { return headers[name.toLowerCase()]; },
    ...overrides,
  };
}

test('allows only an authenticated GET to a result route on an allowlisted host', () => {
  assert.equal(isAuthorizedProductionRedisBypass(request(), authorizedConfig), true);
  assert.equal(isAuthorizedProductionRedisBypass(request({ hostname: 'attacker.example' }), authorizedConfig), false);
  assert.equal(isAuthorizedProductionRedisBypass(request({ method: 'POST' }), authorizedConfig), false);
  assert.equal(isAuthorizedProductionRedisBypass(request({ originalUrl: '/api/results/health' }), authorizedConfig), false);
  assert.equal(isAuthorizedProductionRedisBypass(request({ headers: { authorization: 'Bearer wrong' } }), authorizedConfig), false);
  assert.equal(isAuthorizedProductionRedisBypass(request(), { ...authorizedConfig, staging: true }), false);
});

test('middleware enables the scoped bypass for an authorized request', () => {
  const req = request();
  const middleware = createProductionRedisBypassMiddleware(authorizedConfig);
  let nextCalled = false;
  let cacheControl;
  middleware(req, { set(name, value) { if (name === 'Cache-Control') cacheControl = value; }, sendStatus() { assert.fail('authorized request rejected'); } }, () => { nextCalled = true; });
  assert.equal(req.benchmarkRedisBypass, true);
  assert.equal(cacheControl, 'private, no-store');
  assert.equal(nextCalled, true);
});

test('middleware rejects a bypass request that does not match the allowlist', () => {
  const req = request({ hostname: 'attacker.example' });
  const middleware = createProductionRedisBypassMiddleware(authorizedConfig);
  let status;
  let nextCalled = false;
  middleware(req, { set() {}, sendStatus(code) { status = code; } }, () => { nextCalled = true; });
  assert.equal(status, 404);
  assert.equal(nextCalled, false);
});

test('middleware leaves ordinary requests on their existing path', () => {
  const req = request({ headers: { authorization: undefined, 'x-benchmark-redis-bypass': undefined } });
  const middleware = createProductionRedisBypassMiddleware(authorizedConfig);
  let nextCalled = false;
  middleware(req, { set() {}, sendStatus() { assert.fail('ordinary request was rejected'); } }, () => { nextCalled = true; });
  assert.equal(req.benchmarkRedisBypass, undefined);
  assert.equal(nextCalled, true);
});
