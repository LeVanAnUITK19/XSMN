import crypto from 'node:crypto';

function safeTokenMatch(expectedToken, providedToken) {
  if (!expectedToken || !providedToken) return false;
  const expected = Buffer.from(expectedToken);
  const provided = Buffer.from(providedToken);
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

export function isAuthorizedProductionRedisBypass(req, config) {
  if (!config.enabled || config.staging || req.method !== 'GET') return false;

  const path = String(req.originalUrl || req.url || '').split('?', 1)[0];
  if (!['/api/results', '/api/results/', '/api/results/filter', '/api/results/filter-province'].includes(path)) {
    return false;
  }

  const hostname = String(req.hostname || '').toLowerCase().replace(/\.$/, '');
  if (!hostname || !config.allowedHosts.has(hostname)) return false;

  const auth = req.get?.('authorization') || req.headers?.authorization || '';
  const match = String(auth).match(/^Bearer\s+(.+)$/i);
  return safeTokenMatch(config.token, match?.[1]);
}

export function createProductionRedisBypassMiddleware(config) {
  return function productionRedisBypassMiddleware(req, res, next) {
    const bypassRequested = req.get('x-benchmark-redis-bypass') === 'true';
    if (!bypassRequested) return next();

    if (!isAuthorizedProductionRedisBypass(req, config)) return res.sendStatus(404);

    req.benchmarkRedisBypass = true;
    res.set('Cache-Control', 'private, no-store');
    next();
  };
}
