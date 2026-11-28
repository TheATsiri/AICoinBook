const maximumBody = 12 * 1024 * 1024;

export async function onRequest({ request, env, next }) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/media/')) return next();
  if (url.pathname === '/api/auth/config' && request.method === 'GET') {
    return Response.json({ emailCode: true }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (!env.COINBOOK_FUNCTION_URL || !env.COINBOOK_EDGE_SECRET) return unavailable();
  if (['POST', 'DELETE'].includes(request.method) && request.headers.get('Origin') !== url.origin) {
    return Response.json({ error: 'Το αίτημα προήλθε από μη έγκυρη πηγή.' }, { status: 403 });
  }
  const headers = new Headers();
  for (const name of ['Cookie', 'Content-Type']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('X-Coinbook-Edge', env.COINBOOK_EDGE_SECRET);
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) headers.set('X-Coinbook-Client-IP', ip);
  const contentLength = request.headers.get('Content-Length');
  if (request.body && contentLength !== null) {
    const length = Number(contentLength);
    if (!Number.isInteger(length) || length < 1 || length > maximumBody) {
      return Response.json({ error: 'Μη έγκυρο μέγεθος αιτήματος.' }, { status: 413 });
    }
  }
  try {
    const base = new URL(env.COINBOOK_FUNCTION_URL);
    if (base.protocol !== 'https:') return unavailable();
    base.pathname = base.pathname.replace(/\/$/, '') + url.pathname;
    base.search = url.search;
    return await fetch(base, { method: request.method, headers, body: request.body, redirect: 'error' });
  } catch {
    return unavailable();
  }
}

function unavailable() {
  return Response.json({ error: 'Η υπηρεσία δεν είναι διαθέσιμη αυτή τη στιγμή.' }, {
    status: 503, headers: { 'Cache-Control': 'no-store' },
  });
}
