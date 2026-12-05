import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Copy,
  KeyRound,
  Sparkles,
} from 'lucide-react';
import { apiFetchJson } from '../lib/api';
import type { DiscordAuthActivation } from '../lib/discordOAuth';
import type { DiscordUserSummary } from '../types';
import { DiscordLoginStep } from './DiscordLoginStep';

interface LandingGuideProps {
  initialMode?: 'enter' | 'create';
  connectedDiscord: { user: DiscordUserSummary; discordToken: string } | null;
  onDiscordActivated: (activation: DiscordAuthActivation) => void;
  onSubmitKey: (keyCode: string) => Promise<void>;
  onUseGeneratedKey: (
    keyCode: string,
    discordConn: { user: DiscordUserSummary; discordToken: string },
  ) => void;
  onGoStatus: () => void;
}

export function LandingGuide({
  initialMode = 'enter',
  connectedDiscord,
  onDiscordActivated,
  onSubmitKey,
  onUseGeneratedKey,
  onGoStatus,
}: LandingGuideProps) {
  const [mode, setMode] = useState<'enter' | 'create'>(initialMode);
  const [keyInput, setKeyInput] = useState('');
  const [opening, setOpening] = useState(false);

  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const handleOpenWithKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = keyInput.trim().toUpperCase();
    if (!cleaned) {
      setError('Coloque sua chave para continuar.');
      return;
    }
    setOpening(true);
    try {
      await onSubmitKey(cleaned);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chave inválida.');
    } finally {
      setOpening(false);
    }
  };

  const handleCreateKey = async () => {
    if (!connectedDiscord?.discordToken) return;
    setError(null);
    setGenerating(true);
    try {
      const { res, data } = await apiFetchJson<{ key?: string; error?: string }>(
        '/api/keys/self-generate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ discordToken: connectedDiscord.discordToken }),
        },
      );
      if (!res.ok || !data.key) {
        throw new Error(data.error || 'Não foi possível criar a chave.');
      }
      setGeneratedKey(data.key);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar chave.');
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyKey = async () => {
    if (!generatedKey) return;
    await navigator.clipboard.writeText(generatedKey);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="space-y-12">
      {/* Interactive Visual Hero Stage */}
      <section className="relative rounded-2xl overflow-hidden border border-zinc-800/90 bg-[#0D0D10]">
        <img
          src="/src/assets/images/hero_satan_vault_1796485500801.jpg"
          alt="Portal s4Tan"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-35"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#09090B]/70 via-[#09090B]/80 to-[#09090B]" />

        <div className="relative z-10 px-6 py-12 sm:px-10 sm:py-16 max-w-3xl mx-auto text-center space-y-8">
          <div className="space-y-3">
            <h1 className="text-[clamp(2.25rem,4.5vw,3.5rem)] font-semibold tracking-tight text-zinc-50 [text-wrap:balance]">
              s4Tan login
            </h1>
            <p className="text-base sm:text-lg text-zinc-300 max-w-lg mx-auto">
              Coloque sua chave de acesso ou crie uma chave nova para começar.
            </p>
          </div>

          {/* Interactive Mode Switcher */}
          <div className="inline-flex p-1 rounded-xl bg-zinc-950/90 border border-zinc-800">
            <button
              type="button"
              onClick={() => {
                setMode('enter');
                setError(null);
              }}
              className={`px-5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'enter'
                  ? 'bg-red-600 text-white'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Já tenho uma chave
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('create');
                setError(null);
              }}
              className={`px-5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'create'
                  ? 'bg-red-600 text-white'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Criar chave
            </button>
          </div>

          {/* Interactive Action Card */}
          <div className="max-w-lg mx-auto rounded-xl border border-zinc-800 bg-[#111114]/95 backdrop-blur-md p-6 text-left space-y-5">
            {error && (
              <div className="flex items-start gap-2.5 p-3.5 rounded-lg border border-red-900/60 bg-red-950/35 text-xs text-red-200">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <AnimatePresence mode="wait">
              {mode === 'enter' ? (
                <motion.form
                  key="enter-mode"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16 }}
                  onSubmit={handleOpenWithKey}
                  className="space-y-4"
                >
                  <div className="space-y-1.5">
                    <label
                      htmlFor="home-key-input"
                      className="block text-xs font-medium text-zinc-300"
                    >
                      Cole sua chave de acesso
                    </label>
                    <input
                      id="home-key-input"
                      type="text"
                      value={keyInput}
                      onChange={(e) => setKeyInput(e.target.value)}
                      placeholder="S4T-XXXX-XXXX-XXXX ou VIP-XXXX-XXXX-XXXX"
                      autoComplete="off"
                      className="w-full px-4 py-3.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-red-500 focus:outline-none font-mono text-base tracking-wider text-zinc-100 placeholder:text-zinc-600 uppercase"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={opening}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer"
                  >
                    <KeyRound className="w-4 h-4" />
                    <span>{opening ? 'Abrindo...' : 'Entrar com Chave'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </motion.form>
              ) : (
                <motion.div
                  key="create-mode"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16 }}
                  className="space-y-4"
                >
                  {!connectedDiscord ? (
                    <div className="space-y-4">
                      <p className="text-sm text-zinc-300">
                        Conecte seu Discord para ativar sua conta e criar sua chave.
                      </p>
                      <DiscordLoginStep
                        purpose="self_key"
                        buttonLabel="Conectar Discord"
                        onActivated={onDiscordActivated}
                      />
                    </div>
                  ) : !generatedKey ? (
                    <div className="space-y-4">
                      <div className="flex items-center gap-3 p-3 rounded-lg bg-zinc-950 border border-zinc-800">
                        {connectedDiscord.user.avatar ? (
                          <img
                            src={connectedDiscord.user.avatar}
                            alt={connectedDiscord.user.username}
                            referrerPolicy="no-referrer"
                            className="w-9 h-9 rounded-full border border-zinc-700"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-zinc-800 flex items-center justify-center font-mono text-xs text-zinc-300">
                            DC
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-zinc-100 truncate">
                            {connectedDiscord.user.username}
                          </div>
                          <div className="text-xs text-emerald-400">Conta ativada com sucesso</div>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={generating}
                        onClick={handleCreateKey}
                        className="w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer"
                      >
                        <Sparkles className="w-4 h-4" />
                        <span>{generating ? 'Criando chave...' : 'Criar Minha Chave'}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="p-4 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-3">
                        <code className="font-mono text-lg font-semibold tracking-wider text-zinc-50 select-all">
                          {generatedKey}
                        </code>
                        <button
                          type="button"
                          onClick={handleCopyKey}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-700 hover:bg-zinc-800 text-xs text-zinc-200 cursor-pointer shrink-0"
                        >
                          {copied ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>{copied ? 'Copiada' : 'Copiar'}</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => onUseGeneratedKey(generatedKey, connectedDiscord)}
                        className="w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 text-sm font-semibold transition-colors cursor-pointer"
                      >
                        <span>Continuar com esta Chave</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            <div className="pt-2 border-t border-zinc-800/80 text-center">
              <button
                type="button"
                onClick={onGoStatus}
                className="text-xs text-zinc-400 hover:text-zinc-200 underline underline-offset-4 transition-colors cursor-pointer"
              >
                Já enviou tudo? Verificar andamento
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Simple 3-Step Visual Guide */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="p-5 rounded-xl border border-zinc-800/90 bg-[#111114] space-y-2">
          <div className="font-mono text-xs text-red-400">01. Chave</div>
          <h2 className="text-base font-medium text-zinc-100">Entre ou crie sua chave</h2>
          <p className="text-sm text-zinc-400">
            Cole uma chave que você recebeu ou gere a sua conectando seu Discord acima.
          </p>
        </div>

        <div className="p-5 rounded-xl border border-zinc-800/90 bg-[#111114] space-y-2">
          <div className="font-mono text-xs text-red-400">02. Fotos</div>
          <h2 className="text-base font-medium text-zinc-100">Envie BW e 4 plaquinhas</h2>
          <p className="text-sm text-zinc-400">
            1 BW (Normal) ou 2 BW corte (VIP) + plaquinhas: dog Satan, zenith s4Tan, nd s4Tan e lilith s4Tan.
          </p>
        </div>

        <div className="p-5 rounded-xl border border-zinc-800/90 bg-[#111114] space-y-2">
          <div className="font-mono text-xs text-red-400">03. Acesso</div>
          <h2 className="text-base font-medium text-zinc-100">Receba o link na DM</h2>
          <p className="text-sm text-zinc-400">
            Se aprovado, o bot envia o botão na sua DM para liberar sua entrada.
          </p>
        </div>
      </section>
    </div>
  );
}
