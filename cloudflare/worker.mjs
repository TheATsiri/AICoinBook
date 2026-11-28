const unavailable = () => Response.json(
  { error: 'Ο διακομιστής δεν είναι διαθέσιμος αυτή τη στιγμή. Δοκίμασε ξανά σε λίγο.' },
  { status: 503, headers: { 'Cache-Control': 'no-store' } },
);

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    if (incoming.protocol !== 'https:') {
      incoming.protocol = 'https:';
      return Response.redirect(incoming, 308);
    }
    if (incoming.pathname === '/api/auth/config' && request.method === 'GET') {
      return Response.json({ emailCode: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (!incoming.pathname.startsWith('/api/') && !incoming.pathname.startsWith('/media/') && incoming.pathname !== '/health') {
      return new Response(null, { status: 404 });
    }
    if (!env.COINBOOK_API_ORIGIN || !env.COINBOOK_EDGE_SECRET) return unavailable();

    try {
      const upstream = new URL(env.COINBOOK_API_ORIGIN);
      if (upstream.protocol !== 'https:') return unavailable();
      upstream.pathname = incoming.pathname;
      upstream.search = incoming.search;
      const headers = new Headers(request.headers);
      headers.delete('Host');
      headers.set('X-Coinbook-Edge', env.COINBOOK_EDGE_SECRET);
      headers.set('X-Coinbook-Origin', incoming.origin);
      headers.delete('X-Coinbook-Client-IP');
      const clientIP = request.headers.get('CF-Connecting-IP');
      if (clientIP) headers.set('X-Coinbook-Client-IP', clientIP);
      let body;
      if (request.body) {
        const length = Number(request.headers.get('Content-Length'));
        if (!Number.isInteger(length) || length < 1 || length > 12 * 1024 * 1024) {
          return Response.json({ error: 'Μη έγκυρο μέγεθος αιτήματος.' }, { status: 413 });
        }
        const stream = new FixedLengthStream(length);
        request.body.pipeTo(stream.writable).catch(() => {});
        body = stream.readable;
      }
      const response = await fetch(upstream, { method: request.method, headers, body, redirect: 'manual' });
      if (incoming.pathname.startsWith('/api/') && !response.headers.get('Content-Type')?.startsWith('application/json')) {
        return unavailable();
      }
      if (response.status >= 300 && response.status < 400) return unavailable();
      return response;
    } catch {
      return unavailable();
    }
  },
};
