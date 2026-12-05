import type { CandidateSession, DiscordUserSummary } from '../types';
import { apiFetchJson } from './api';

export interface DiscordAuthActivation {
  discordToken: string;
  purpose?: 'self_key' | 'session';
  clientToken?: string | null;
  user: DiscordUserSummary;
  session?: CandidateSession | null;
}

export async function fetchDiscordAuthUrl(params: {
  purpose: 'self_key' | 'session';
  sessionId?: string;
  sessionToken?: string;
}): Promise<{ url: string; callbackUrl: string }> {
  const qs = new URLSearchParams({
    purpose: params.purpose,
    origin: window.location.origin,
  });
  if (params.sessionId) {
    qs.set('sessionId', params.sessionId);
  }

  const headers: Record<string, string> = {};
  if (params.sessionToken) {
    headers['x-session-token'] = params.sessionToken;
  }

  const { res, data } = await apiFetchJson<{
    url?: string;
    callbackUrl?: string;
    error?: string;
  }>(`/api/auth/discord/url?${qs.toString()}`, { headers });
  if (!res.ok || !data.url) {
    throw new Error(data.error || 'Não foi possível iniciar o login com o Discord.');
  }
  return { url: data.url, callbackUrl: data.callbackUrl || '' };
}

export async function redeemDiscordActivationCode(params: {
  code: string;
  sessionId?: string;
  sessionToken?: string;
}): Promise<DiscordAuthActivation> {
  const { res, data } = await apiFetchJson<{
    ok?: boolean;
    purpose?: 'self_key' | 'session';
    discordToken?: string;
    clientToken?: string | null;
    user?: DiscordUserSummary;
    session?: CandidateSession | null;
    error?: string;
  }>('/api/auth/discord/redeem-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: params.code.trim().toUpperCase(),
      sessionId: params.sessionId,
      sessionToken: params.sessionToken,
    }),
  });
  if (!res.ok || !data.discordToken || !data.user) {
    throw new Error(data.error || 'Código inválido ou expirado.');
  }
  return {
    discordToken: data.discordToken,
    purpose: data.purpose,
    clientToken: data.clientToken ?? null,
    user: data.user,
    session: data.session ?? null,
  };
}
