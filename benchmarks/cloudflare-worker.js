const CACHEABLE_PATHS = new Set([
  '/api/results',
  '/api/results/filter',
  '/api/results/filter-province',
]);

export default {
  async fetch(request, env) {
    if (!env.BACKEND_ORIGIN) return new Response('BACKEND_ORIGIN is required', { status: 500 });

    const incomingUrl = new URL(request.url);
    const origin = new URL(env.BACKEND_ORIGIN);
    const targetUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, origin);
    const originHeaders = new Headers(request.headers);
    const cacheVariant = originHeaders.get('X-Benchmark-Cache-Variant');
    originHeaders.delete('X-Benchmark-Cache-Variant');
    const originRequest = new Request(targetUrl, {
      method: request.method,
      headers: originHeaders,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
      redirect: 'manual',
    });

    const canCache = request.method === 'GET'
      && CACHEABLE_PATHS.has(incomingUrl.pathname)
      && !request.headers.has('authorization')
      && !request.headers.has('cookie');

    if (!canCache) return fetch(originRequest);

    // Variants are restricted to the staging benchmark Worker and let each
    // cold-cache repetition start with a distinct edge-cache key.
    const cacheUrl = new URL(request.url);
    cacheUrl.searchParams.set('__benchmark_accept_encoding', request.headers.get('accept-encoding') || 'identity');
    if (env.BENCHMARK_MODE === 'true' && cacheVariant) {
      cacheUrl.searchParams.set('__benchmark_cache_variant', cacheVariant.slice(0, 80));
    }
    const cacheRequest = new Request(cacheUrl.toString(), { method: 'GET' });
    const cache = caches.default;
    const hit = await cache.match(cacheRequest);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set('X-Benchmark-Edge-Cache', 'HIT');
      return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
    }

    const originResponse = await fetch(originRequest);
    if (originResponse.status !== 200) return originResponse;

    const ttlSeconds = Math.max(1, Math.min(3600, Number(env.EDGE_TTL_SECONDS || 300)));
    const cacheHeaders = new Headers(originResponse.headers);
    cacheHeaders.set('Cache-Control', `public, max-age=${ttlSeconds}`);
    cacheHeaders.set('X-Benchmark-Edge-Cache', 'MISS');
    const cacheable = new Response(originResponse.body, {
      status: originResponse.status,
      statusText: originResponse.statusText,
      headers: cacheHeaders,
    });
    try {
      await cache.put(cacheRequest, cacheable.clone());
    } catch {
      // Serve a correct origin response even when Cloudflare declines to cache it.
    }
    return cacheable;
  },
};
