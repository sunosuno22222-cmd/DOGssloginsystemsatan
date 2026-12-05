import { useState } from 'react';
import { AlertCircle, ArrowRight, Check, Copy, KeyRound } from 'lucide-react';
import { apiFetchJson } from '../lib/api';
import type { DiscordAuthActivation } from '../lib/discordOAuth';
import type { DiscordUserSummary } from '../types';
import { DiscordLoginStep } from './DiscordLoginStep';

interface SelfKeySectionProps {
  connectedDiscord: { user: DiscordUserSummary; discordToken: string } | null;
  onDiscordActivated: (activation: DiscordAuthActivation) => void;
  onUseKeyInSession: (
    keyCode: string,
    discordConn: { user: DiscordUserSummary; discordToken: string },
  ) => void;
}

export function SelfKeySection({
  connectedDiscord,
  onDiscordActivated,
  onUseKeyInSession,
}: SelfKeySectionProps) {
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGenerateKey = async () => {
    if (!connectedDiscord?.discordToken) return;
    setError(null);
    setGenerating(true);
    try {
      const { res, data } = await apiFetchJson<{
        key?: string;
        error?: string;
      }>('/api/keys/self-generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ discordToken: connectedDiscord.discordToken }),
      });
      if (!res.ok || !data.key) {
        throw new Error(data.error || 'Falha ao gerar chave.');
      }
      setGeneratedKey(data.key);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar chave.');
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async () => {
    if (!generatedKey) return;
    await navigator.clipboard.writeText(generatedKey);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section className="max-w-xl mx-auto space-y-6 py-6">
      <div className="space-y-2 text-center">
        <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-100">
          Criar Chave de Acesso
        </h2>
        <p className="text-sm text-zinc-400">
          Conecte sua conta do Discord ao bot para gerar sua chave.
        </p>
      </div>

      {error && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-red-900/60 bg-red-950/30 text-sm text-red-200">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      <div className="rounded-xl border border-zinc-800 bg-[#111114] divide-y divide-zinc-800/80">
        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="font-mono text-xs text-red-400">01. Discord</div>
              <h3 className="text-base font-medium text-zinc-100">Conectar conta ao bot</h3>
            </div>

            {connectedDiscord && (
              <div className="flex items-center gap-3 shrink-0">
                {connectedDiscord.user.avatar ? (
                  <img
                    src={connectedDiscord.user.avatar}
                    alt={connectedDiscord.user.username}
                    referrerPolicy="no-referrer"
                    className="w-9 h-9 rounded-full border border-zinc-700"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-zinc-800 flex items-center justify-center text-xs font-mono text-zinc-300">
                    DC
                  </div>
                )}
                <div className="text-left">
                  <div className="text-sm font-medium text-zinc-100">
                    {connectedDiscord.user.username}
                  </div>
                  <div className="text-xs text-emerald-400">Conta ativada</div>
                </div>
              </div>
            )}
          </div>

          {!connectedDiscord && (
            <DiscordLoginStep
              purpose="self_key"
              buttonLabel="Conectar Discord"
              onActivated={onDiscordActivated}
            />
          )}
        </div>

        <div className="p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="font-mono text-xs text-red-400">02. Chave</div>
              <h3 className="text-base font-medium text-zinc-100">Gerar chave</h3>
            </div>

            <button
              type="button"
              disabled={!connectedDiscord || generating}
              onClick={handleGenerateKey}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:bg-zinc-800 disabled:text-zinc-500 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              <KeyRound className="w-4 h-4" />
              <span>{generating ? 'Criando...' : 'Criar Chave'}</span>
            </button>
          </div>

          {generatedKey && connectedDiscord && (
            <div className="p-4 rounded-lg border border-zinc-800 bg-zinc-950/90 space-y-4">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                <code className="font-mono text-lg font-semibold tracking-wider text-zinc-50 select-all">
                  {generatedKey}
                </code>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copied ? 'Copiada' : 'Copiar'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onUseKeyInSession(generatedKey, connectedDiscord)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Continuar</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
