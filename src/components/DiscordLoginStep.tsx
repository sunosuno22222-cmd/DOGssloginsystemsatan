import { useState } from 'react';
import { AlertCircle, Link2 } from 'lucide-react';
import { fetchDiscordAuthUrl, type DiscordAuthActivation } from '../lib/discordOAuth';

interface DiscordLoginStepProps {
  purpose: 'self_key' | 'session';
  sessionId?: string;
  sessionToken?: string;
  buttonLabel?: string;
  onActivated?: (activation: DiscordAuthActivation) => void;
}

export function DiscordLoginStep({
  purpose,
  sessionId,
  sessionToken,
  buttonLabel = 'Conectar Discord',
}: DiscordLoginStepProps) {
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startDiscordLogin = async () => {
    setError(null);
    setLoadingUrl(true);
    try {
      const { url } = await fetchDiscordAuthUrl({ purpose, sessionId, sessionToken });
      // Direct navigation in current window (or top window when inside an iframe)
      if (window.top && window.top !== window.self) {
        try {
          window.top.location.assign(url);
          return;
        } catch {
          // Fallback to current window navigation
        }
      }
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao abrir login Discord.');
      setLoadingUrl(false);
    }
  };

  return (
    <div className="space-y-3">
      {error && (
        <div className="flex items-start gap-2.5 p-3.5 rounded-lg border border-red-900/60 bg-red-950/35 text-xs text-red-200">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="button"
        disabled={loadingUrl}
        onClick={() => void startDiscordLogin()}
        className="w-full inline-flex items-center justify-center gap-2.5 px-5 py-3.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer"
      >
        <Link2 className="w-4 h-4" />
        <span>{loadingUrl ? 'Redirecionando ao Discord...' : buttonLabel}</span>
      </button>
    </div>
  );
}
