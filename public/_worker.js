// Retired paths can outlive a deployment in the Pages asset cache.
export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/lookbook' || pathname === '/moodboard') {
      return new Response('Gone', {
        status: 410,
        headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
