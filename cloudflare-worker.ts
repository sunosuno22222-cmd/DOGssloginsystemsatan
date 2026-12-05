interface WorkerAssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface WorkerEnv {
  ASSETS: WorkerAssetsBinding;
  RENDER_BACKEND_URL?: string;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith('/api/');
    const isOAuthCallback =
      url.pathname === '/auth/callback' || url.pathname === '/auth/callback/';

    if (isApi || isOAuthCallback) {
      let backendRaw = (env.RENDER_BACKEND_URL || '').trim().replace(/\/+$/, '');
      if (backendRaw && !/^https?:\/\//i.test(backendRaw)) {
        backendRaw = `https://${backendRaw}`;
      }
      if (!backendRaw) {
        if (isOAuthCallback) {
          return Response.redirect(
            `${url.origin}/?dc_error=${encodeURIComponent('Backend do Render não conectado no Cloudflare (defina RENDER_BACKEND_URL).')}`,
            302,
          );
        }
        return new Response(
          JSON.stringify({
            error:
              'Backend do Render não conectado no Cloudflare Worker. Defina RENDER_BACKEND_URL nas variáveis do Cloudflare Worker com o link do seu Web Service no Render (ex: https://s4tan-login.onrender.com).',
          }),
          {
            status: 503,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          },
        );
      }

      const targetUrl = `${backendRaw}${url.pathname}${url.search}`;
      const headers = new Headers(request.headers);
      headers.delete('host');
      headers.set('x-forwarded-host', url.host);
      headers.set('x-forwarded-proto', url.protocol.replace(':', ''));
      headers.set('x-public-origin', url.origin);

      const init: RequestInit = {
        method: request.method,
        headers,
        redirect: 'manual',
      };

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        init.body = request.body;
      }

      try {
        return await fetch(targetUrl, init);
      } catch {
        if (isOAuthCallback) {
          return Response.redirect(
            `${url.origin}/?dc_error=${encodeURIComponent('Falha ao conectar ao backend no Render. Verifique RENDER_BACKEND_URL.')}`,
            302,
          );
        }
        return new Response(
          JSON.stringify({
            error:
              'Não foi possível conectar ao servidor Node no Render (RENDER_BACKEND_URL). Verifique se o Web Service no Render está online.',
          }),
          {
            status: 502,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          },
        );
      }
    }

    return env.ASSETS.fetch(request);
  },
};
