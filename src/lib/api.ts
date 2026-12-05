const RAW_API_BASE = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return RAW_API_BASE ? `${RAW_API_BASE}${normalized}` : normalized;
}

export async function parseApiJson<T>(res: Response): Promise<T> {
  const raw = await res.text();
  const trimmed = raw.trim();

  if (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<HTML') ||
    trimmed.startsWith('<')
  ) {
    throw new Error(
      'Este domínio retornou HTML em vez da API JSON. Conecte o Cloudflare Worker (RENDER_BACKEND_URL) ao seu Web Service do Render ou configure VITE_API_URL.',
    );
  }

  if (!trimmed) {
    return {} as T;
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(
      `Resposta inválida da API (HTTP ${res.status}). Verifique se o servidor Node no Render está rodando.`,
    );
  }
}

export async function apiFetchJson<T>(
  path: string,
  init?: RequestInit,
): Promise<{ res: Response; data: T }> {
  const res = await fetch(apiUrl(path), init);
  const data = await parseApiJson<T>(res);
  return { res, data };
}
