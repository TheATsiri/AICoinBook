import { isEnglishCatalogRequest, translateCatalogResponse } from '../catalog-translation.js';

const maximumBody = 12 * 1024 * 1024;

export async function onRequest({ request, env, next }) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/media/')) return next();
  const isHealthCheck = url.pathname === '/api/health';
  if (isHealthCheck && request.method !== 'GET') {
    return Response.json({ ok: false }, {
      status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
    });
  }
  if (!env.COINBOOK_FUNCTION_URL || !env.COINBOOK_EDGE_SECRET) {
    console.error('Coinbook Pages binding missing', {
      functionUrl: Boolean(env.COINBOOK_FUNCTION_URL),
      edgeSecret: Boolean(env.COINBOOK_EDGE_SECRET),
    });
    return isHealthCheck ? healthResponse(false) : unavailable();
  }
  if (['POST', 'DELETE'].includes(request.method) && request.headers.get('Origin') !== url.origin) {
    return Response.json({ error: 'Το αίτημα προήλθε από μη έγκυρη πηγή.' }, { status: 403 });
  }
  const headers = new Headers();
  if (!isHealthCheck) {
    for (const name of ['Cookie', 'Content-Type']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const ip = request.headers.get('CF-Connecting-IP');
    if (ip) headers.set('X-Coinbook-Client-IP', ip);
  }
  headers.set('X-Coinbook-Edge', env.COINBOOK_EDGE_SECRET);
  const contentLength = request.headers.get('Content-Length');
  if (request.body && contentLength !== null) {
    const length = Number(contentLength);
    if (!Number.isInteger(length) || length < 1 || length > maximumBody) {
      return Response.json({ error: 'Μη έγκυρο μέγεθος αιτήματος.' }, { status: 413 });
    }
  }
  try {
    const base = new URL(env.COINBOOK_FUNCTION_URL);
    if (base.protocol !== 'https:') return isHealthCheck ? healthResponse(false) : unavailable();
    base.pathname = base.pathname.replace(/\/$/, '') + (isHealthCheck ? '/health' : url.pathname);
    base.search = isHealthCheck ? '' : url.search;
    const response = await fetch(base.href, {
      method: request.method, headers, ...(request.body ? { body: request.body } : {}), redirect: 'manual',
      ...(isHealthCheck ? { signal: AbortSignal.timeout(8000) } : {}),
    });
    if (isHealthCheck) {
      if (!response.ok) {
        await response.body?.cancel();
        return healthResponse(false);
      }
      return healthResponse((await response.json())?.ok === true);
    }
    if (response.status >= 300 && response.status < 400) {
      console.error('Coinbook upstream returned an unexpected redirect', response.status);
      return unavailable();
    }
    if (response.ok && env.COINBOOK_TRANSLATION && isEnglishCatalogRequest(request, url.pathname)) {
      return await translateCatalogResponse(response, env.COINBOOK_TRANSLATION);
    }
    return response;
  } catch (error) {
    console.error('Coinbook upstream request failed', error instanceof Error ? error.name : 'UnknownError');
    return isHealthCheck ? healthResponse(false) : unavailable();
  }
}

function healthResponse(ok) {
  return Response.json({ ok }, {
    status: ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

function unavailable() {
  return Response.json({ error: 'Η υπηρεσία δεν είναι διαθέσιμη αυτή τη στιγμή.' }, {
    status: 503, headers: { 'Cache-Control': 'no-store' },
  });
}
