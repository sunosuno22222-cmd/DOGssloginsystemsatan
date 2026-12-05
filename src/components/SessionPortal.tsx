import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Crown,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import { apiFetchJson } from '../lib/api';
import type { DiscordAuthActivation } from '../lib/discordOAuth';
import {
  formatStatusLabel,
  getProofSlotConfigForTier,
  type CandidateSession,
  type DiscordUserSummary,
  type ProofSlotKey,
} from '../types';
import { DiscordLoginStep } from './DiscordLoginStep';
import { ProtectedImage } from './ProtectedImage';

interface SessionPortalProps {
  initialKeyCode?: string;
  preconnectedDiscord?: { user: DiscordUserSummary; discordToken: string } | null;
  activeSession: CandidateSession | null;
  sessionToken: string | null;
  onDiscordActivated: (activation: DiscordAuthActivation) => void;
  onSessionChange: (session: CandidateSession | null, token: string | null) => void;
}

export function SessionPortal({
  initialKeyCode = '',
  preconnectedDiscord = null,
  activeSession,
  sessionToken,
  onDiscordActivated,
  onSessionChange,
}: SessionPortalProps) {
  const [keyInput, setKeyInput] = useState(initialKeyCode);
  const [opening, setOpening] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedFiles, setSelectedFiles] = useState<Partial<Record<ProofSlotKey, File>>>({});
  const [previewUrls, setPreviewUrls] = useState<Partial<Record<ProofSlotKey, string>>>({});
  const fileInputsRef = useRef<Partial<Record<ProofSlotKey, HTMLInputElement | null>>>({});

  useEffect(() => {
    if (initialKeyCode) {
      setKeyInput(initialKeyCode);
    }
  }, [initialKeyCode]);

  // Clean up local object URLs on unmount
  useEffect(() => {
    return () => {
      Object.values(previewUrls).forEach((url) => {
        if (url) URL.revokeObjectURL(url);
      });
    };
  }, [previewUrls]);

  // Auto-refresh session while waiting review or DM
  useEffect(() => {
    if (!activeSession || !sessionToken) return;
    if (
      activeSession.status !== 'pending_review' &&
      activeSession.status !== 'approved' &&
      activeSession.status !== 'dm_sent' &&
      activeSession.status !== 'link_issued'
    ) {
      return;
    }

    const interval = window.setInterval(async () => {
      try {
        const { res, data } = await apiFetchJson<{ session: CandidateSession }>(
          `/api/sessions/${activeSession.id}`,
          {
            headers: { 'x-session-token': sessionToken },
          },
        );
        if (res.ok && data.session) {
          onSessionChange(data.session, sessionToken);
        }
      } catch {
        // Ignore transient poll failure
      }
    }, 8000);

    return () => window.clearInterval(interval);
  }, [activeSession, sessionToken, onSessionChange]);

  const handleOpenSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = keyInput.trim().toUpperCase();
    if (!cleaned) {
      setError('Cole uma chave de acesso válida para abrir a sessão.');
      return;
    }

    setOpening(true);
    try {
      const { res, data } = await apiFetchJson<{
        session?: CandidateSession;
        clientToken?: string;
        error?: string;
      }>('/api/sessions/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keyCode: cleaned }),
      });
      if (!res.ok || !data.session || !data.clientToken) {
        throw new Error(data.error || 'Não foi possível abrir a sessão.');
      }

      let latestSession = data.session;
      const latestToken = data.clientToken;

      // If user already connected Discord on "Gerar Key", link it seamlessly
      if (preconnectedDiscord?.discordToken && !latestSession.discordUserId) {
        const { res: linkRes, data: linkedData } = await apiFetchJson<{
          session?: CandidateSession;
        }>(`/api/sessions/${latestSession.id}/connect-discord`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': latestToken,
          },
          body: JSON.stringify({ discordToken: preconnectedDiscord.discordToken }),
        });
        if (linkRes.ok && linkedData.session) {
          latestSession = linkedData.session;
        }
      }

      onSessionChange(latestSession, latestToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao abrir sessão.');
    } finally {
      setOpening(false);
    }
  };

  const handleSelectFile = (slot: ProofSlotKey, file: File | null) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Envie apenas imagens PNG, JPG ou WEBP.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Cada imagem deve ter no máximo 10 MB.');
      return;
    }

    setError(null);
    setPreviewUrls((prev) => {
      if (prev[slot]) URL.revokeObjectURL(prev[slot]!);
      return { ...prev, [slot]: URL.createObjectURL(file) };
    });
    setSelectedFiles((prev) => ({ ...prev, [slot]: file }));
  };

  const handleClearFile = (slot: ProofSlotKey) => {
    setPreviewUrls((prev) => {
      if (prev[slot]) URL.revokeObjectURL(prev[slot]!);
      const copy = { ...prev };
      delete copy[slot];
      return copy;
    });
    setSelectedFiles((prev) => {
      const copy = { ...prev };
      delete copy[slot];
      return copy;
    });
    const input = fileInputsRef.current[slot];
    if (input) input.value = '';
  };

  const handleUploadProofs = async () => {
    if (!activeSession || !sessionToken) return;
    setError(null);

    const slotConfig = getProofSlotConfigForTier(activeSession.tier);
    const missingSlots = slotConfig.filter(
      (cfg) =>
        !selectedFiles[cfg.slot] &&
        !activeSession.proofs.some((existing) => existing.slot === cfg.slot),
    );

    if (missingSlots.length > 0) {
      setError(
        `Faltam ${missingSlots.length} imagem(ns): ${missingSlots.map((m) => m.plateText).join(', ')}.`,
      );
      return;
    }

    const formData = new FormData();
    for (const cfg of slotConfig) {
      const file = selectedFiles[cfg.slot];
      if (file) {
        formData.append(cfg.slot, file);
      }
    }

    setUploading(true);
    try {
      const { res, data } = await apiFetchJson<{
        session?: CandidateSession;
        error?: string;
      }>(`/api/sessions/${activeSession.id}/upload`, {
        method: 'POST',
        headers: { 'x-session-token': sessionToken },
        body: formData,
      });
      if (!res.ok || !data.session) {
        throw new Error(data.error || 'Erro ao enviar imagens.');
      }
      onSessionChange(data.session, sessionToken);
      setSelectedFiles({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha no envio das provas.');
    } finally {
      setUploading(false);
    }
  };

  const handleSessionDiscordActivated = async (activation: DiscordAuthActivation) => {
    onDiscordActivated(activation);
    if (!activeSession || !sessionToken) return;
    if (activation.session) {
      onSessionChange(activation.session, sessionToken);
      return;
    }
    try {
      const { res, data } = await apiFetchJson<{
        session?: CandidateSession;
        error?: string;
      }>(`/api/sessions/${activeSession.id}/connect-discord`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-session-token': sessionToken,
        },
        body: JSON.stringify({ discordToken: activation.discordToken }),
      });
      if (res.ok && data.session) {
        onSessionChange(data.session, sessionToken);
      }
    } catch {
      // Handled by activation step
    }
  };

  const handleManualRefresh = async () => {
    if (!activeSession || !sessionToken) return;
    setRefreshing(true);
    try {
      const { res, data } = await apiFetchJson<{ session: CandidateSession }>(
        `/api/sessions/${activeSession.id}`,
        {
          headers: { 'x-session-token': sessionToken },
        },
      );
      if (res.ok && data.session) {
        onSessionChange(data.session, sessionToken);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar sessão.');
    } finally {
      setRefreshing(false);
    }
  };

  // Phase 1: Enter Key to open session
  if (!activeSession || !sessionToken) {
    return (
      <section className="max-w-xl mx-auto py-8 space-y-6">
        <div className="space-y-2">
          <div className="text-xs text-zinc-400">Etapa Inicial</div>
          <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-100">
            Abrir Sessão de Login
          </h2>
          <p className="text-sm text-zinc-400 leading-relaxed">
            Cole a chave de acesso recebida no Discord ou gerada pelo site. O sistema identifica
            automaticamente se ela é Membro Normal ou Membro VIP.
          </p>
        </div>

        {error && (
          <div className="flex items-start gap-3 p-4 rounded-xl border border-red-900/60 bg-red-950/30 text-sm text-red-200">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <form
          onSubmit={handleOpenSession}
          className="p-6 rounded-xl border border-zinc-800 bg-[#111114] space-y-5"
        >
          <div className="space-y-2">
            <label htmlFor="access-key-input" className="block text-sm font-medium text-zinc-200">
              Chave de Acesso
            </label>
            <input
              id="access-key-input"
              type="text"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="S4T-XXXX-XXXX-XXXX ou VIP-XXXX-XXXX-XXXX"
              autoComplete="off"
              className="w-full px-4 py-3 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-red-500 focus:outline-none font-mono text-sm tracking-wider text-zinc-100 placeholder:text-zinc-600 uppercase"
            />
          </div>

          <button
            type="submit"
            disabled={opening}
            className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer"
          >
            <KeyRound className="w-4 h-4" />
            <span>{opening ? 'Validando Chave...' : 'Validar Chave e Abrir Sessão'}</span>
          </button>
        </form>
      </section>
    );
  }

  const isVip = activeSession.tier === 'vip';
  const slotConfig = getProofSlotConfigForTier(activeSession.tier);
  const uploadedCount = slotConfig.filter((cfg) =>
    activeSession.proofs.some((p) => p.slot === cfg.slot),
  ).length;
  const allUploaded = uploadedCount === slotConfig.length;
  const readyCount = slotConfig.filter(
    (c) => Boolean(selectedFiles[c.slot]) || activeSession.proofs.some((p) => p.slot === c.slot),
  ).length;

  return (
    <section className="max-w-5xl mx-auto space-y-8 py-4">
      {/* Session Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-zinc-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <span className="font-mono text-zinc-300">{activeSession.keyCode}</span>
            <span aria-hidden="true">·</span>
            <span className={isVip ? 'text-amber-400 font-semibold' : 'text-zinc-300 font-medium'}>
              {isVip ? 'Membro VIP' : 'Membro Normal'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Sessão {activeSession.id.slice(0, 8)}</span>
            <span aria-hidden="true">·</span>
            <span className="text-red-400 font-medium">
              {formatStatusLabel(activeSession.status)}
            </span>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight text-zinc-100">
            Verificação de Entrada s4Tan
          </h2>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-800 hover:bg-zinc-900 text-xs font-medium text-zinc-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>

          <button
            type="button"
            onClick={() => onSessionChange(null, null)}
            className="px-3.5 py-2 rounded-lg border border-zinc-800 hover:bg-zinc-900 text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Trocar Chave
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-red-900/60 bg-red-950/30 text-sm text-red-200">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {isVip && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-amber-800/60 bg-amber-950/20 text-sm text-amber-100">
          <Crown className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold text-amber-300">
              Acesso Membro VIP Identificado
            </div>
            <p className="text-xs text-amber-100/85 leading-relaxed">
              Envie <strong>2 BW corte + 4 plaquinhas</strong>. Membro VIP tem acesso diferenciado:
              nunca é banido em nenhuma situação e, ao ganhar confiança, pode se tornar Subdono,
              Administrador ou Moderador com permissões exclusivas.
            </p>
          </div>
        </div>
      )}

      {/* Upload images step */}
      {!allUploaded && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1">
              <div className="font-mono text-xs text-red-400">01. Envio de Imagens</div>
              <h3 className="text-lg font-medium text-zinc-100">
                {isVip
                  ? 'Envie 2 BW corte e as 4 plaquinhas nominais'
                  : 'Envie 1 BW e as 4 plaquinhas nominais'}
              </h3>
              <p className="text-sm text-zinc-400">
                Selecione uma foto para cada quadro abaixo (PNG, JPG ou WEBP, máx. 10 MB cada).
              </p>
            </div>
            <div className="font-mono text-xs text-zinc-400 tabular-nums">
              {readyCount}/{slotConfig.length} selecionadas
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {slotConfig.map((cfg) => {
              const localPreview = previewUrls[cfg.slot];
              const savedProof = activeSession.proofs.find((p) => p.slot === cfg.slot);

              return (
                <div
                  key={cfg.slot}
                  className="rounded-xl border border-zinc-800 bg-[#111114] p-4 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-zinc-400">{cfg.title}</span>
                      {(localPreview || savedProof) && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      )}
                    </div>
                    <div className="font-mono text-sm font-semibold text-zinc-100">
                      {cfg.plateText}
                    </div>
                    <p className="text-xs text-zinc-500">{cfg.hint}</p>
                  </div>

                  {localPreview ? (
                    <div className="relative aspect-[4/3] rounded-lg overflow-hidden border border-zinc-800 bg-zinc-950">
                      <img
                        src={localPreview}
                        alt={cfg.plateText}
                        className="w-full h-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => handleClearFile(cfg.slot)}
                        aria-label={`Remover ${cfg.plateText}`}
                        className="absolute top-2 right-2 p-1.5 rounded-md bg-zinc-950/90 border border-zinc-700 text-zinc-200 hover:bg-red-600 hover:border-red-500 transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : savedProof ? (
                    <div className="aspect-[4/3] rounded-lg overflow-hidden border border-zinc-800 bg-zinc-950">
                      <ProtectedImage
                        filename={savedProof.filename}
                        alt={cfg.plateText}
                        sessionToken={sessionToken}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => fileInputsRef.current[cfg.slot]?.click()}
                      className="aspect-[4/3] rounded-lg border border-dashed border-zinc-700 hover:border-red-500/70 bg-zinc-950/60 hover:bg-zinc-900/60 flex flex-col items-center justify-center gap-2 text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
                    >
                      <Upload className="w-5 h-5" />
                      <span className="text-xs font-medium">Selecionar imagem</span>
                    </button>
                  )}

                  <input
                    ref={(el) => {
                      fileInputsRef.current[cfg.slot] = el;
                    }}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => handleSelectFile(cfg.slot, e.target.files?.[0] ?? null)}
                  />
                </div>
              );
            })}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={uploading || readyCount < slotConfig.length}
              onClick={handleUploadProofs}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-red-600 hover:bg-red-500 disabled:bg-zinc-800 disabled:text-zinc-500 text-white text-sm font-medium transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <Upload className="w-4 h-4" />
              <span>
                {uploading
                  ? `Enviando ${slotConfig.length} imagens...`
                  : 'Enviar Imagens para Verificação'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Step 2: Connect Discord Bot after images are uploaded */}
      {allUploaded && !activeSession.discordUserId && (
        <div className="rounded-xl border border-zinc-800 bg-[#111114] p-6 sm:p-8 space-y-6 max-w-xl">
          <div className="space-y-2">
            <div className="font-mono text-xs text-red-400">02. Conexão Discord</div>
            <h3 className="text-xl font-semibold text-zinc-100">
              Conecte seu Discord ao bot
            </h3>
            <p className="text-sm leading-relaxed text-zinc-400">
              Se for aprovado, você receberá na sua DM o botão{' '}
              <strong className="text-zinc-200">Pegar Link</strong> para entrar no servidor.
            </p>
          </div>

          {preconnectedDiscord ? (
            <button
              type="button"
              onClick={() => handleSessionDiscordActivated(preconnectedDiscord)}
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium transition-colors cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Vincular como {preconnectedDiscord.user.username}</span>
            </button>
          ) : (
            <DiscordLoginStep
              purpose="session"
              sessionId={activeSession.id}
              sessionToken={sessionToken}
              buttonLabel="Conectar Discord"
              onActivated={handleSessionDiscordActivated}
            />
          )}
        </div>
      )}

      {/* Step 3: Post-submission status & proof overview */}
      {allUploaded && activeSession.discordUserId && (
        <div className="space-y-6">
          <div className="rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                {activeSession.discordAvatar ? (
                  <img
                    src={activeSession.discordAvatar}
                    alt={activeSession.discordUsername || 'Discord'}
                    referrerPolicy="no-referrer"
                    className="w-11 h-11 rounded-full border border-zinc-700"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-full bg-zinc-800 flex items-center justify-center font-mono text-xs text-zinc-300">
                    DC
                  </div>
                )}
                <div>
                  <div className="text-sm font-semibold text-zinc-100">
                    {activeSession.discordUsername}
                  </div>
                  <div className="font-mono text-xs text-zinc-500 tabular-nums">
                    Discord ID {activeSession.discordUserId}
                  </div>
                </div>
              </div>

              <div className="text-left sm:text-right">
                <div className="text-xs text-zinc-500">Status Atual</div>
                <div className="text-sm font-semibold text-zinc-100">
                  {formatStatusLabel(activeSession.status)}
                </div>
              </div>
            </div>

            {activeSession.status === 'pending_review' && (
              <p className="text-sm text-zinc-400 leading-relaxed">
                Tudo pronto por aqui. A administração está analisando suas imagens (
                {isVip ? '2 BW corte + 4 plaquinhas' : '1 BW + 4 plaquinhas'}). Mantenha sua DM do
                Discord aberta para receber o botão <strong className="text-zinc-200">Pegar Link</strong>{' '}
                caso seja aprovado.
              </p>
            )}

            {(activeSession.status === 'approved' || activeSession.status === 'dm_sent') && (
              <div className="p-4 rounded-lg border border-emerald-900/50 bg-emerald-950/25 text-sm text-emerald-200 space-y-1">
                <p className="font-medium">
                  Sua entrada foi aprovada!
                </p>
                {activeSession.dmError ? (
                  <p className="text-amber-300 text-xs">
                    Aviso ao enviar DM: {activeSession.dmError}. Abra suas mensagens diretas no
                    servidor e peça ao ADM para reenviar a DM.
                  </p>
                ) : (
                  <p className="text-xs text-emerald-300/90">
                    Verifique sua DM no Discord e clique no botão &quot;Pegar Link&quot; enviado pelo
                    bot. O link gerado é de uso único e será excluído automaticamente após entrar.
                  </p>
                )}
              </div>
            )}

            {activeSession.status === 'link_issued' && (
              <div className="p-4 rounded-lg border border-zinc-700 bg-zinc-900/70 text-sm text-zinc-200 space-y-1">
                <p className="font-medium">Convite único gerado pelo botão na DM</p>
                <p className="text-xs text-zinc-400">
                  Entre pelo link enviado na sua DM. Não compartilhe com ninguém — se mais de uma
                  pessoa entrar por ele, todas as contas envolvidas serão banidas.
                </p>
              </div>
            )}

            {activeSession.status === 'entered' && (
              <div className="p-4 rounded-lg border border-emerald-900/50 bg-emerald-950/25 text-sm text-emerald-200">
                Entrada confirmada no servidor. O convite único foi excluído automaticamente pelo bot.
              </div>
            )}

            {activeSession.status === 'rejected' && (
              <div className="p-4 rounded-lg border border-red-900/60 bg-red-950/30 text-sm text-red-200">
                Verificação recusada: {activeSession.rejectReason || 'Provas não aprovadas.'}
              </div>
            )}

            {activeSession.status === 'banned' && (
              <div className="flex items-start gap-3 p-4 rounded-lg border border-red-900/70 bg-red-950/40 text-sm text-red-200">
                <ShieldAlert className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Bloqueio Anti-Leak Acionado</p>
                  <p className="text-xs text-red-300 mt-1">
                    {activeSession.banReason ||
                      'Uso compartilhado ou indevido do link único detectado pelo bot.'}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Thumbnails of submitted proofs */}
          <div className="space-y-3">
            <h4 className="text-sm font-medium text-zinc-300">
              Imagens enviadas ({uploadedCount}/{slotConfig.length})
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {activeSession.proofs.map((proof) => (
                <div
                  key={proof.slot}
                  className="rounded-lg border border-zinc-800 bg-[#111114] overflow-hidden"
                >
                  <div className="aspect-square bg-zinc-950">
                    <ProtectedImage
                      filename={proof.filename}
                      alt={proof.label}
                      sessionToken={sessionToken}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-2 text-[11px] font-mono text-zinc-400 truncate">
                    {proof.label}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
