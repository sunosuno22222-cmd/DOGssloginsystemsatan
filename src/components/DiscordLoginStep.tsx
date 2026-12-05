import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Link2, RefreshCw } from 'lucide-react';
import {
  fetchDiscordAuthUrl,
  redeemDiscordActivationCode,
  type DiscordAuthActivation,
} from '../lib/discordOAuth';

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
  onActivated,
}: DiscordLoginStepProps) {
  const [waitingForCode, setWaitingForCode] = useState(false);
  const [activationCode, setActivationCode] = useState('');
  const [submittingCode, setSubmittingCode] = useState(false);
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successUser, setSuccessUser] = useState<string | null>(null);
  const lastOpenedUrlRef = useRef<string | null>(null);

  const redeemCode = async (codeToRedeem: string) => {
    const clean = codeToRedeem.trim().toUpperCase();
    if (!clean) {
      setError('Cole o código de ativação do Discord.');
      return;
    }
    setError(null);
    setSubmittingCode(true);
    try {
      const activation = await redeemDiscordActivationCode({
        code: clean,
        sessionId,
        sessionToken,
      });
      setSuccessUser(activation.user.username);
      setWaitingForCode(false);
      setActivationCode('');
      try {
        localStorage.removeItem('s4tan_latest_auth_code');
      } catch {
        // Ignore
      }
      onActivated?.(activation);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Código inválido ou expirado.');
    } finally {
      setSubmittingCode(false);
    }
  };

  const startDiscordLogin = async () => {
    setError(null);
    setLoadingUrl(true);
    try {
      const { url } = await fetchDiscordAuthUrl({ purpose, sessionId, sessionToken });
      lastOpenedUrlRef.current = url;
      // Open in a new tab/window so the main page stays open
      const popup = window.open(url, '_blank');
      setWaitingForCode(true);
      if (!popup || popup.closed || typeof popup.closed === 'undefined') {
        setError(
          'A janela do Discord foi aberta ou bloqueada pelo navegador. Conclua o login e cole a chave que aparecer na tela.',
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao abrir login Discord.');
    } finally {
      setLoadingUrl(false);
    }
  };

  // Listen for postMessage or focus sync from the callback window
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data && typeof event.data === 'object' && event.data.type === 'DISCORD_AUTH_CODE') {
        const receivedCode = String(event.data.code || '');
        if (receivedCode) {
          setActivationCode(receivedCode);
          setWaitingForCode(true);
          void redeemCode(receivedCode);
        }
      }
    };

    const handleFocus = () => {
      try {
        const cached = localStorage.getItem('s4tan_latest_auth_code');
        if (cached && waitingForCode) {
          setActivationCode(cached);
          localStorage.removeItem('s4tan_latest_auth_code');
          void redeemCode(cached);
        }
      } catch {
        // Ignore
      }
    };

    window.addEventListener('message', handleMessage);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('focus', handleFocus);
    };
  }, [waitingForCode, sessionId, sessionToken]);

  if (successUser) {
    return (
      <div className="flex items-center gap-2.5 p-3.5 rounded-lg border border-emerald-900/60 bg-emerald-950/25 text-xs text-emerald-200">
        <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
        <span>
          Conta ativada com sucesso: <strong className="text-zinc-100">{successUser}</strong>
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      {error && (
        <div className="flex items-start gap-2.5 p-3.5 rounded-lg border border-red-900/60 bg-red-950/35 text-xs text-red-200">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {waitingForCode ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void redeemCode(activationCode);
          }}
          className="space-y-3 p-4 rounded-xl border border-zinc-800 bg-zinc-950/80"
        >
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-300">
              Cole a chave ou código que apareceu no Discord
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus
                value={activationCode}
                onChange={(e) => setActivationCode(e.target.value.toUpperCase())}
                placeholder="DC-XXXX-XXXX ou código do ticket"
                className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-zinc-900 border border-zinc-700 focus:border-red-500 focus:outline-none font-mono text-sm tracking-wider text-zinc-100 placeholder:text-zinc-600 uppercase"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submittingCode || !activationCode.trim()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{submittingCode ? 'Ativando Conta...' : 'Ativar Conta com Código'}</span>
          </button>

          <div className="pt-1 flex items-center justify-between text-[11px] text-zinc-400">
            <button
              type="button"
              onClick={() => void startDiscordLogin()}
              className="inline-flex items-center gap-1 text-red-400 hover:text-red-300 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Abrir Discord de novo</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setWaitingForCode(false);
                setError(null);
              }}
              className="text-zinc-500 hover:text-zinc-300 cursor-pointer"
            >
              Voltar ao botão
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            disabled={loadingUrl}
            onClick={() => void startDiscordLogin()}
            className="w-full inline-flex items-center justify-center gap-2.5 px-5 py-3.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer"
          >
            <Link2 className="w-4 h-4" />
            <span>{loadingUrl ? 'Abrindo Discord...' : buttonLabel}</span>
          </button>

          <div className="text-center">
            <button
              type="button"
              onClick={() => {
                setWaitingForCode(true);
                setError(null);
              }}
              className="text-[11px] text-zinc-500 hover:text-zinc-300 transition-colors cursor-pointer"
            >
              Já tenho o código ou chave gerada
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
