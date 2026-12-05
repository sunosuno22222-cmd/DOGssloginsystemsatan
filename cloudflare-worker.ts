import { S4TanDurableObject } from './worker/durable-app.ts';
import type { ScheduledController, WorkerEnv, WorkerExecutionContext } from './worker/types.ts';

export { S4TanDurableObject };

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith('/api/');
    const isOAuthCallback =
      url.pathname === '/auth/callback' || url.pathname === '/auth/callback/';
    const isInteractions =
      url.pathname === '/interactions' || url.pathname === '/interactions/';

    if (isApi || isOAuthCallback || isInteractions) {
      if (!env.S4TAN_DO) {
        return new Response(
          JSON.stringify({
            error:
              'Durable Object S4TAN_DO não configurado no Worker. Verifique o wrangler.jsonc e faça redeploy no Cloudflare.',
          }),
          {
            status: 503,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          },
        );
      }

      const id = env.S4TAN_DO.idFromName('s4tan-primary');
      const stub = env.S4TAN_DO.get(id);
      return stub.fetch(request);
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(
    _controller: ScheduledController,
    env: WorkerEnv,
    ctx: WorkerExecutionContext,
  ): Promise<void> {
    if (!env.S4TAN_DO) return;
    const id = env.S4TAN_DO.idFromName('s4tan-primary');
    const stub = env.S4TAN_DO.get(id);
    ctx.waitUntil(
      stub.fetch('https://s4tan.internal/api/internal/cron', {
        method: 'POST',
      }),
    );
  },
};
