import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  KeyRound,
  LogOut,
  RefreshCw,
  Send,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetchJson } from '../lib/api';
import {
  formatStatusLabel,
  type AdminOverviewData,
  type AdminSessionItem,
} from '../types';
import { ProtectedImage } from './ProtectedImage';

interface AdminDashboardProps {
  adminToken: string;
  onExitAdmin: () => void;
  onSessionExpired: () => void;
}

type AdminTab = 'sessions' | 'keys' | 'bot' | 'logs';
type SessionFilter = 'all' | 'pending' | 'approved' | 'entered' | 'blocked';

export function AdminDashboard({
  adminToken,
  onExitAdmin,
  onSessionExpired,
}: AdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('sessions');
  const [filter, setFilter] = useState<SessionFilter>('all');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [zoomFilename, setZoomFilename] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  // Keys generator form
  const [keyNote, setKeyNote] = useState('');
  const [keyCount, setKeyCount] = useState(1);
  const [keyTier, setKeyTier] = useState<'normal' | 'vip'>('normal');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Bot config form
  const [botTokenInput, setBotTokenInput] = useState('');
  const [clientIdInput, setClientIdInput] = useState('');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [guildIdInput, setGuildIdInput] = useState('');
  const [keyChannelInput, setKeyChannelInput] = useState('');
  const [logChannelInput, setLogChannelInput] = useState('');
  const [accessPanelChannelInput, setAccessPanelChannelInput] = useState('');
  const [configInitialized, setConfigInitialized] = useState(false);
  const [selectedGuildDraft, setSelectedGuildDraft] = useState('');

  const fetchOverview = useCallback(async () => {
    try {
      const { res, data: payload } = await apiFetchJson<
        AdminOverviewData & { error?: string }
      >(`/api/admin/overview?origin=${encodeURIComponent(window.location.origin)}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(payload.error || 'Falha ao carregar painel administrativo.');
      }
      setData(payload);
      if (payload.guilds.length > 0 && !selectedGuildDraft) {
        setSelectedGuildDraft(payload.config.guildId || payload.guilds[0].id);
      }
      if (!configInitialized) {
        setClientIdInput(payload.config.clientId);
        setGuildIdInput(payload.config.guildId);
        setKeyChannelInput(payload.config.keyChannelId);
        setLogChannelInput(payload.config.logChannelId || '');
        setAccessPanelChannelInput(payload.config.accessPanelChannelId || '');
        setConfigInitialized(true);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar dados.');
    } finally {
      setLoading(false);
    }
  }, [adminToken, configInitialized, onSessionExpired, selectedGuildDraft]);

  useEffect(() => {
    void fetchOverview();
    const timer = window.setInterval(() => {
      void fetchOverview();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [fetchOverview]);

  const filteredSessions = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.sessions.filter((s) => {
      if (filter === 'pending' && s.status !== 'pending_review') return false;
      if (
        filter === 'approved' &&
        !['approved', 'dm_sent', 'link_issued'].includes(s.status)
      ) {
        return false;
      }
      if (filter === 'entered' && s.status !== 'entered') return false;
      if (filter === 'blocked' && !['rejected', 'banned'].includes(s.status)) return false;

      if (!q) return true;
      return (
        s.keyCode.toLowerCase().includes(q) ||
        (s.discordUsername || '').toLowerCase().includes(q) ||
        (s.discordUserId || '').includes(q)
      );
    });
  }, [data, filter, search]);

  const selectedSession: AdminSessionItem | null = useMemo(() => {
    if (!data || !selectedSessionId) return null;
    return data.sessions.find((s) => s.id === selectedSessionId) ?? null;
  }, [data, selectedSessionId]);

  const runSessionAction = async (
    sessionId: string,
    action: 'approve' | 'resend-dm' | 'reject' | 'ban',
    body?: Record<string, unknown>,
  ) => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { res, data: result } = await apiFetchJson<{
        error?: string;
        dmSent?: boolean;
        dmError?: string | null;
      }>(`/api/admin/sessions/${sessionId}/${action}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(body || {}),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(result.error || 'Erro ao executar ação.');
      }
      if (action === 'approve' || action === 'resend-dm') {
        if (result.dmSent) {
          setNotice('Sessão aprovada e DM com botão "Pegar Link" enviada no Discord.');
        } else {
          setNotice(
            `Sessão aprovada. Aviso DM: ${result.dmError || 'Bot offline ou DM fechada.'}`,
          );
        }
      } else if (action === 'reject') {
        setNotice('Sessão rejeitada.');
        setRejectReason('');
      } else if (action === 'ban') {
        setNotice('Usuário(s) banido(s) e convite revogado.');
      }
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na operação.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleGenerateKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { res, data: result } = await apiFetchJson<{
        keys?: Array<{ code: string }>;
        error?: string;
      }>('/api/admin/keys', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ note: keyNote, count: keyCount, tier: keyTier }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok || !result.keys) {
        throw new Error(result.error || 'Falha ao gerar chave.');
      }
      setKeyNote('');
      setNotice(`${result.keys.length} chave(s) gerada(s): ${result.keys.map((k) => k.code).join(', ')}`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar chaves.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevokeKey = async (code: string) => {
    setActionBusy(true);
    setError(null);
    try {
      const { res, data: result } = await apiFetchJson<{ error?: string }>(
        `/api/admin/keys/${encodeURIComponent(code)}/revoke`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
        },
      );
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(result.error || 'Erro ao revogar chave.');
      }
      setNotice(`Chave ${code} revogada.`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao revogar chave.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveBotConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { res, data: result } = await apiFetchJson<{
        ok?: boolean;
        error?: string;
        bot?: { status: string; botTag: string | null; lastError: string | null };
        syncResult?: {
          interactionsOk: boolean;
          interactionsError: string | null;
          commandsOk: boolean;
          commandsError: string | null;
        } | null;
      }>('/api/admin/bot-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          botToken: botTokenInput,
          clientId: clientIdInput,
          clientSecret: clientSecretInput,
          guildId: guildIdInput,
          keyChannelId: keyChannelInput,
          logChannelId: logChannelInput,
          accessPanelChannelId: accessPanelChannelInput,
          origin: window.location.origin,
        }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(result.error || 'Erro ao salvar configurações.');
      }
      setBotTokenInput('');
      setClientSecretInput('');
      if (result.bot?.status === 'online') {
        const extraWarnings = [
          result.syncResult && !result.syncResult.interactionsOk
            ? `Aviso Interactions URL: ${result.syncResult.interactionsError || 'configure manualmente no Portal'}`
            : '',
          result.syncResult && !result.syncResult.commandsOk
            ? `Aviso comandos (/): ${result.syncResult.commandsError || 'verifique escopo applications.commands'}`
            : '',
        ].filter(Boolean);
        setNotice(
          `Configurações salvas! Bot conectado como ${result.bot.botTag}.${
            extraWarnings.length ? ` (${extraWarnings.join(' · ')})` : ' Endpoint e comandos sincronizados!'
          }`,
        );
      } else if (result.bot?.lastError) {
        setNotice(`Configurações salvas, mas o bot retornou erro: ${result.bot.lastError}`);
      } else {
        setNotice('Configurações do bot e canais salvas.');
      }
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar configuração.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveChannelsOnly = async () => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { res, data: result } = await apiFetchJson<{ error?: string }>(
        '/api/admin/bot-config',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            logChannelId: logChannelInput,
            accessPanelChannelId: accessPanelChannelInput,
          }),
        },
      );
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(result.error || 'Erro ao salvar canais.');
      }
      setNotice('Canais de Log e Pedir Acesso salvos com sucesso.');
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar canais.');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePublishAccessPanel = async () => {
    if (!accessPanelChannelInput) {
      setError('Selecione primeiro o Canal de Pedir Acesso.');
      return;
    }
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { res, data: result } = await apiFetchJson<{
        ok?: boolean;
        emojisCount?: number;
        error?: string;
      }>('/api/admin/publish-access-panel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          channelId: accessPanelChannelInput,
          origin: window.location.origin,
        }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(result.error || 'Erro ao publicar painel de acesso.');
      }
      setNotice(
        `Painel estilizado "Pedir Acesso" publicado no canal com ${result.emojisCount ?? 0} emojis personalizados!`,
      );
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao publicar painel no Discord.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSelectGuild = async (guildId: string) => {
    if (!guildId) {
      setError('Selecione um servidor Discord.');
      return;
    }
    setActionBusy(true);
    setNotice(null);
    setError(null);
    try {
      const { res, data: result } = await apiFetchJson<{
        ok?: boolean;
        error?: string;
        bot?: { guildName: string | null };
        admins?: Array<{ id: string }>;
      }>('/api/admin/select-guild', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ guildId }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(result.error || 'Não foi possível selecionar o servidor.');
      }
      setGuildIdInput(guildId);
      setNotice(
        `Servidor ${result.bot?.guildName || guildId} conectado! ${result.admins?.length ?? 0} administrador(es) detectado(s).`,
      );
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao selecionar servidor.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleReconnectBot = async () => {
    setActionBusy(true);
    setNotice(null);
    setError(null);
    try {
      const { res, data: result } = await apiFetchJson<{
        error?: string;
        bot?: { status: string; botTag: string | null; lastError: string | null };
        syncResult?: {
          interactionsOk: boolean;
          interactionsError: string | null;
          commandsOk: boolean;
          commandsError: string | null;
        } | null;
      }>('/api/admin/bot-reconnect', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ origin: window.location.origin }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        throw new Error(result.error || 'Falha ao reconectar bot.');
      }
      if (result.bot?.status === 'online') {
        const extraWarnings = [
          result.syncResult && !result.syncResult.interactionsOk
            ? `Endpoint de interações: ${result.syncResult.interactionsError || 'cole manualmente no Discord Developer Portal'}`
            : '',
          result.syncResult && !result.syncResult.commandsOk
            ? `Comandos: ${result.syncResult.commandsError || 'erro ao registrar'}`
            : '',
        ].filter(Boolean);
        setNotice(
          `Bot reconectado: ${result.bot.botTag}.${
            extraWarnings.length ? ` (${extraWarnings.join(' · ')})` : ' Botões e comandos sincronizados!'
          }`,
        );
      } else {
        setError(result.bot?.lastError || 'Bot não configurado ou offline.');
      }
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao reconectar bot.');
    } finally {
      setActionBusy(false);
    }
  };

  const copyText = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedCode(text);
    window.setTimeout(() => setCopiedCode(null), 1600);
  };

  const stats = useMemo(() => {
    const sessions = data?.sessions || [];
    return {
      pending: sessions.filter((s) => s.status === 'pending_review').length,
      approved: sessions.filter((s) => ['approved', 'dm_sent', 'link_issued'].includes(s.status))
        .length,
      entered: sessions.filter((s) => s.status === 'entered').length,
      banned: sessions.filter((s) => s.status === 'banned').length,
    };
  }, [data]);

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-zinc-800 bg-[#0D0D10] p-4 flex flex-col justify-between gap-6">
        <div className="space-y-6">
          <div className="flex items-center justify-between px-2 pt-1">
            <div className="flex items-center gap-2.5">
              <img
                src="/src/assets/images/emblem_satan_seal_1796485500884.jpg"
                alt="s4Tan"
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded-md object-cover border border-zinc-800"
              />
              <span className="font-semibold tracking-tight text-zinc-100 whitespace-nowrap">
                s4Tan Admin
              </span>
            </div>
          </div>

          <nav className="flex lg:flex-col gap-1 overflow-x-auto">
            <button
              type="button"
              onClick={() => setTab('sessions')}
              className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === 'sessions'
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
              }`}
            >
              <Users className="w-4 h-4" />
              <span>Sessões ({data?.sessions.length ?? 0})</span>
            </button>

            <button
              type="button"
              onClick={() => setTab('keys')}
              className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === 'keys'
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
              }`}
            >
              <KeyRound className="w-4 h-4" />
              <span>Chaves ({data?.keys.length ?? 0})</span>
            </button>

            <button
              type="button"
              onClick={() => setTab('bot')}
              className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === 'bot'
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
              }`}
            >
              <Settings className="w-4 h-4" />
              <span>Bot &amp; OAuth2</span>
            </button>

            <button
              type="button"
              onClick={() => setTab('logs')}
              className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === 'logs'
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
              }`}
            >
              <FileText className="w-4 h-4" />
              <span>Auditoria</span>
            </button>
          </nav>
        </div>

        <div className="space-y-3 pt-4 border-t border-zinc-800/80">
          <div className="px-2 text-xs space-y-1">
            <div className="text-zinc-500">Bot Discord</div>
            <div className="font-medium text-zinc-200 truncate">
              {data?.bot.status === 'online'
                ? data.bot.botTag || 'Online'
                : data?.bot.status === 'error'
                  ? 'Erro de conexão'
                  : data?.bot.status === 'connecting'
                    ? 'Conectando...'
                    : 'Não configurado'}
            </div>
            {data?.bot.guildName && (
              <div className="text-zinc-500 truncate">{data.bot.guildName}</div>
            )}
          </div>

          <button
            type="button"
            onClick={onExitAdmin}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-zinc-800 hover:bg-zinc-900 text-xs font-medium text-zinc-300 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Voltar ao Site</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-14 px-6 border-b border-zinc-800 flex items-center justify-between gap-4">
          <div className="text-sm text-zinc-400 truncate">
            <span>s4Tan login</span>
            <span className="mx-2 text-zinc-600">/</span>
            <span className="text-zinc-100 font-medium">
              {tab === 'sessions'
                ? 'Sessões de Verificação'
                : tab === 'keys'
                  ? 'Chaves de Acesso'
                  : tab === 'bot'
                    ? 'Configuração Bot & Cloudflare'
                    : 'Logs de Segurança'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => void fetchOverview()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-800 hover:bg-zinc-900 text-xs font-medium text-zinc-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Atualizar</span>
          </button>
        </header>

        <main className="flex-1 p-6 space-y-6 max-w-7xl w-full mx-auto">
          {error && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-lg border border-red-900/60 bg-red-950/30 text-sm text-red-200">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-lg border border-emerald-900/60 bg-emerald-950/25 text-sm text-emerald-200">
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-400" />
              <span>{notice}</span>
            </div>
          )}

          {/* Metrics Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 border-b border-zinc-800/80 pb-6">
            <div>
              <div className="text-xs text-zinc-500">Aguardando Análise</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-100 mt-1">
                {stats.pending}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Aprovados / DM</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-100 mt-1">
                {stats.approved}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Entraram no Servidor</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-emerald-400 mt-1">
                {stats.entered}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Banidos (Anti-Leak)</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-red-400 mt-1">
                {stats.banned}
              </div>
            </div>
          </div>

          {loading ? (
            <div className="space-y-3">
              <div className="h-10 rounded-lg bg-zinc-900 animate-pulse" />
              <div className="h-10 rounded-lg bg-zinc-900 animate-pulse" />
              <div className="h-10 rounded-lg bg-zinc-900 animate-pulse" />
            </div>
          ) : tab !== 'bot' && data && data.guildSelectionRequired ? (
            <div className="max-w-2xl mx-auto rounded-xl border border-zinc-800 bg-[#111114] p-6 sm:p-8 space-y-6">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-lg bg-red-950/50 border border-red-900/60 flex items-center justify-center shrink-0">
                  <Server className="w-5 h-5 text-red-400" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-lg font-semibold text-zinc-100">
                    Selecione o Servidor Principal
                  </h2>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Antes de usar o painel, escolha em qual servidor do Discord o bot deve atuar. Os
                    membros com permissão de Administrador desse servidor receberão as fotos na DM
                    para aprovar ou rejeitar pedidos.
                  </p>
                </div>
              </div>

              {data.bot.status !== 'online' ? (
                <div className="rounded-lg border border-amber-900/50 bg-amber-950/20 p-4 space-y-3 text-xs text-amber-200">
                  <p>
                    O bot ainda não está conectado ({data.bot.lastError || data.bot.status}).
                    Verifique as variáveis de ambiente ou clique em reconectar.
                  </p>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={handleReconnectBot}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-medium cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Reconectar Bot</span>
                  </button>
                </div>
              ) : data.guilds.length === 0 ? (
                <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-5 space-y-4 text-xs text-zinc-300">
                  <p>
                    O bot <strong>{data.bot.botTag}</strong> está online, mas ainda não foi
                    adicionado a nenhum servidor do Discord.
                  </p>
                  {data.bot.applicationId &&
                    data.config.clientId &&
                    data.bot.applicationId !== data.config.clientId && (
                      <div className="p-3 rounded-lg border border-amber-900/60 bg-amber-950/25 text-amber-200">
                        Aviso: O <code className="font-mono">DISCORD_CLIENT_ID</code> configurado (
                        <code className="font-mono">{data.config.clientId}</code>) é diferente do ID
                        deste bot (<code className="font-mono">{data.bot.applicationId}</code>). O
                        link abaixo já usa o ID correto do bot.
                      </div>
                    )}
                  {(data.bot.applicationId || data.config.clientId) && (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <a
                          href={`https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(data.bot.applicationId || data.config.clientId)}&permissions=8&scope=bot%20applications.commands`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-medium"
                        >
                          <Bot className="w-4 h-4" />
                          <span>Adicionar Bot ao Servidor</span>
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            void copyText(
                              `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(data.bot.applicationId || data.config.clientId)}&permissions=8&scope=bot%20applications.commands`,
                            )
                          }
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-zinc-200 cursor-pointer"
                        >
                          {copiedCode ===
                          `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(data.bot.applicationId || data.config.clientId)}&permissions=8&scope=bot%20applications.commands` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>Copiar Link de Convite</span>
                        </button>
                      </div>
                      <p className="text-[11px] text-zinc-400 leading-relaxed">
                        Se aparecer erro 401 no Discord ao abrir pelo preview, copie o link acima e
                        cole diretamente no navegador onde sua conta Discord está logada.
                      </p>
                    </div>
                  )}
                  <div>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void fetchOverview()}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-zinc-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Atualizar Lista de Servidores</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2">
                    {data.guilds.map((guild) => {
                      const active = selectedGuildDraft === guild.id;
                      return (
                        <button
                          key={guild.id}
                          type="button"
                          onClick={() => setSelectedGuildDraft(guild.id)}
                          className={`w-full flex items-center justify-between gap-4 p-3.5 rounded-xl border text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-red-500 bg-red-950/20'
                              : 'border-zinc-800 bg-zinc-950 hover:border-zinc-700'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            {guild.iconUrl ? (
                              <img
                                src={guild.iconUrl}
                                alt={guild.name}
                                referrerPolicy="no-referrer"
                                className="w-10 h-10 rounded-lg object-cover border border-zinc-800 shrink-0"
                              />
                            ) : (
                              <div className="w-10 h-10 rounded-lg bg-zinc-800 flex items-center justify-center font-semibold text-sm text-zinc-200 shrink-0">
                                {guild.name.slice(0, 2).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-zinc-100 truncate">
                                {guild.name}
                              </div>
                              <div className="text-xs text-zinc-500 font-mono tabular-nums">
                                ID: {guild.id} · {guild.memberCount} membros
                              </div>
                            </div>
                          </div>
                          {active && <CheckCircle2 className="w-5 h-5 text-red-400 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void fetchOverview()}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-xs font-medium text-zinc-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Atualizar Servidores</span>
                    </button>

                    <button
                      type="button"
                      disabled={actionBusy || !selectedGuildDraft}
                      onClick={() => void handleSelectGuild(selectedGuildDraft)}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      <span>Confirmar Servidor e Continuar</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* TAB 1: SESSIONS */}
              {tab === 'sessions' && (
                <div className="space-y-6">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-zinc-900 border border-zinc-800">
                      {(
                        [
                          ['all', 'Todas'],
                          ['pending', 'Pendentes'],
                          ['approved', 'Aprovadas'],
                          ['entered', 'Concluídas'],
                          ['blocked', 'Recusadas / Banidas'],
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setFilter(value)}
                          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            filter === value
                              ? 'bg-zinc-800 text-zinc-100'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Buscar por chave, usuário ou ID..."
                      className="w-full md:w-72 px-3.5 py-2 rounded-lg bg-[#111114] border border-zinc-800 focus:border-red-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
                    />
                  </div>

                  {filteredSessions.length === 0 ? (
                    <div className="rounded-xl border border-zinc-800 bg-[#111114] p-10 text-center space-y-2">
                      <p className="text-sm font-medium text-zinc-200">
                        Nenhuma sessão encontrada neste filtro
                      </p>
                      <p className="text-xs text-zinc-500">
                        Quando candidatos abrirem sessões com uma chave e enviarem as provas, elas
                        aparecerão aqui para revisão.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-zinc-800 bg-[#111114] overflow-x-auto">
                      <table className="w-full text-left border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-zinc-800 text-xs text-zinc-500">
                            <th className="py-3 px-4 font-medium">Chave</th>
                            <th className="py-3 px-4 font-medium">Conta Discord</th>
                            <th className="py-3 px-4 font-medium">Provas</th>
                            <th className="py-3 px-4 font-medium">Status</th>
                            <th className="py-3 px-4 font-medium text-right">Atualizada</th>
                            <th className="py-3 px-4 font-medium text-right">Ação</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/70">
                          {filteredSessions.map((s) => (
                            <tr
                              key={s.id}
                              onClick={() => setSelectedSessionId(s.id)}
                              className={`hover:bg-zinc-900/60 transition-colors cursor-pointer ${
                                selectedSessionId === s.id ? 'bg-zinc-900/90' : ''
                              }`}
                            >
                              <td className="py-3 px-4 font-mono text-xs text-zinc-200">
                                <div>{s.keyCode}</div>
                                <div
                                  className={`text-[10px] font-semibold ${
                                    s.tier === 'vip' ? 'text-amber-400' : 'text-zinc-500'
                                  }`}
                                >
                                  {s.tier === 'vip' ? 'VIP (2 BW Corte)' : 'Normal'}
                                </div>
                              </td>
                              <td className="py-3 px-4 text-xs text-zinc-300">
                                {s.discordUsername ? (
                                  <div>
                                    <div>{s.discordUsername}</div>
                                    <div className="font-mono text-[11px] text-zinc-500 tabular-nums">
                                      {s.discordUserId}
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-zinc-500">Não conectado</span>
                                )}
                              </td>
                              <td className="py-3 px-4 font-mono text-xs tabular-nums text-zinc-300">
                                {s.proofs.length}/{s.tier === 'vip' ? 6 : 5}
                              </td>
                              <td className="py-3 px-4 text-xs">
                                <span
                                  className={
                                    s.status === 'banned' || s.status === 'rejected'
                                      ? 'text-red-400'
                                      : s.status === 'entered'
                                        ? 'text-emerald-400'
                                        : s.status === 'pending_review'
                                          ? 'text-amber-400'
                                          : 'text-zinc-300'
                                  }
                                >
                                  {formatStatusLabel(s.status)}
                                </span>
                              </td>
                              <td className="py-3 px-4 font-mono text-xs tabular-nums text-zinc-500 text-right">
                                {new Date(s.updatedAt).toLocaleString('pt-BR')}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedSessionId(s.id);
                                  }}
                                  className="text-xs font-medium text-red-400 hover:text-red-300 cursor-pointer"
                                >
                                  Analisar
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Selected Session Inspector */}
                  {selectedSession && (
                    <div className="rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-6">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800 pb-4">
                        <div>
                          <div className="flex items-center gap-2 text-xs text-zinc-400">
                            <span className="font-mono">{selectedSession.keyCode}</span>
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                selectedSession.tier === 'vip'
                                  ? 'text-amber-400 font-semibold'
                                  : 'text-zinc-300'
                              }
                            >
                              {selectedSession.tier === 'vip' ? 'Membro VIP' : 'Membro Normal'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatStatusLabel(selectedSession.status)}</span>
                          </div>
                          <h3 className="text-lg font-semibold text-zinc-100 mt-1">
                            {selectedSession.discordUsername || 'Candidato sem Discord vinculado'}
                          </h3>
                          {selectedSession.discordUserId && (
                            <p className="font-mono text-xs text-zinc-500 tabular-nums">
                              Discord ID: {selectedSession.discordUserId}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => setSelectedSessionId(null)}
                          className="self-start p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      {/* 5 Proof Images Grid */}
                      <div className="space-y-3">
                        <h4 className="text-xs font-medium text-zinc-400">
                          Provas Enviadas (clique na foto para ampliar)
                        </h4>
                        {selectedSession.proofs.length === 0 ? (
                          <p className="text-xs text-zinc-500">
                            O candidato ainda não enviou imagens nesta sessão.
                          </p>
                        ) : (
                          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                            {selectedSession.proofs.map((proof) => (
                              <div
                                key={proof.slot}
                                className="rounded-lg border border-zinc-800 bg-zinc-950 overflow-hidden"
                              >
                                <div className="aspect-square">
                                  <ProtectedImage
                                    filename={proof.filename}
                                    alt={proof.label}
                                    adminToken={adminToken}
                                    onClick={() => setZoomFilename(proof.filename)}
                                    className="w-full h-full object-cover cursor-zoom-in hover:opacity-90 transition-opacity"
                                  />
                                </div>
                                <div className="p-2 text-[11px] font-mono text-zinc-300 truncate">
                                  {proof.label}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {selectedSession.dmError && (
                        <div className="p-3 rounded-lg border border-amber-900/50 bg-amber-950/20 text-xs text-amber-200">
                          Erro DM: {selectedSession.dmError}
                        </div>
                      )}

                      {selectedSession.inviteCode && (
                        <div className="text-xs text-zinc-400 font-mono">
                          Convite gerado: {selectedSession.inviteCode} ·{' '}
                          {selectedSession.inviteDeleted ? 'Excluído automaticamente' : 'Ativo'} ·
                          Entradas registradas: {selectedSession.joinedUserIds.length}
                        </div>
                      )}

                      {/* Admin Decision Controls */}
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pt-4 border-t border-zinc-800">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            disabled={
                              actionBusy ||
                              !selectedSession.discordUserId ||
                              selectedSession.status === 'banned'
                            }
                            onClick={() => runSessionAction(selectedSession.id, 'approve')}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Aprovar e Enviar DM (&quot;Pegar Link&quot;)</span>
                          </button>

                          {(selectedSession.status === 'approved' ||
                            selectedSession.status === 'dm_sent') && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => runSessionAction(selectedSession.id, 'resend-dm')}
                              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-zinc-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>Reenviar DM</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={actionBusy || selectedSession.status === 'banned'}
                            onClick={() =>
                              runSessionAction(selectedSession.id, 'ban', {
                                reason: 'Banimento administrativo s4Tan',
                              })
                            }
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-red-900/70 bg-red-950/30 hover:bg-red-900/50 disabled:opacity-50 text-red-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>Banir Conta</span>
                          </button>
                        </div>

                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            placeholder="Motivo da rejeição (opcional)"
                            className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 placeholder:text-zinc-600 w-56"
                          />
                          <button
                            type="button"
                            disabled={actionBusy || selectedSession.status === 'banned'}
                            onClick={() =>
                              runSessionAction(selectedSession.id, 'reject', {
                                reason: rejectReason,
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-zinc-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5 text-red-400" />
                            <span>Rejeitar</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: ACCESS KEYS */}
              {tab === 'keys' && (
                <div className="space-y-6">
                  <form
                    onSubmit={handleGenerateKeys}
                    className="rounded-xl border border-zinc-800 bg-[#111114] p-5 flex flex-col sm:flex-row items-stretch sm:items-end gap-4"
                  >
                    <div className="flex-1 space-y-1.5">
                      <label className="block text-xs text-zinc-400">
                        Observação / Candidato (opcional)
                      </label>
                      <input
                        type="text"
                        value={keyNote}
                        onChange={(e) => setKeyNote(e.target.value)}
                        placeholder="Ex: Chave para fulano"
                        className="w-full px-3.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-600"
                      />
                    </div>

                    <div className="w-full sm:w-44 space-y-1.5">
                      <label className="block text-xs text-zinc-400">Tipo de Membro</label>
                      <select
                        value={keyTier}
                        onChange={(e) => setKeyTier(e.target.value === 'vip' ? 'vip' : 'normal')}
                        className="w-full px-3.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:border-red-500 focus:outline-none"
                      >
                        <option value="normal">Normal (1 BW)</option>
                        <option value="vip">VIP (2 BW Corte)</option>
                      </select>
                    </div>

                    <div className="w-full sm:w-28 space-y-1.5">
                      <label className="block text-xs text-zinc-400">Quantidade</label>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={keyCount}
                        onChange={(e) => setKeyCount(Number(e.target.value))}
                        className="w-full px-3.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-sm text-zinc-100"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={actionBusy}
                      className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <KeyRound className="w-4 h-4" />
                      <span>Gerar Chave(s)</span>
                    </button>
                  </form>

                  <div className="rounded-xl border border-zinc-800 bg-[#111114] overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-zinc-800 text-xs text-zinc-500">
                          <th className="py-3 px-4 font-medium">Chave</th>
                          <th className="py-3 px-4 font-medium">Tipo</th>
                          <th className="py-3 px-4 font-medium">Origem</th>
                          <th className="py-3 px-4 font-medium">Gerada por</th>
                          <th className="py-3 px-4 font-medium">Status</th>
                          <th className="py-3 px-4 font-medium text-right">Criada em</th>
                          <th className="py-3 px-4 font-medium text-right">Ações</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/70">
                        {(data?.keys || []).map((k) => (
                          <tr key={k.code} className="hover:bg-zinc-900/50">
                            <td className="py-3 px-4 font-mono text-xs text-zinc-100">{k.code}</td>
                            <td className="py-3 px-4 text-xs">
                              <span
                                className={
                                  k.tier === 'vip'
                                    ? 'text-amber-400 font-semibold'
                                    : 'text-zinc-400'
                                }
                              >
                                {k.tier === 'vip' ? 'VIP' : 'Normal'}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-xs text-zinc-400">
                              {k.source === 'discord_channel'
                                ? 'Discord'
                                : k.source === 'website_self'
                                  ? 'Site (Auto)'
                                  : 'Admin'}
                            </td>
                            <td className="py-3 px-4 text-xs text-zinc-300">
                              {k.createdByDiscordTag || k.note || 'Admin'}
                            </td>
                            <td className="py-3 px-4 text-xs">
                              <span
                                className={
                                  k.status === 'active'
                                    ? 'text-emerald-400'
                                    : k.status === 'revoked'
                                      ? 'text-red-400'
                                      : 'text-zinc-400'
                                }
                              >
                                {k.status === 'active'
                                  ? 'Ativa'
                                  : k.status === 'used'
                                    ? 'Utilizada'
                                    : 'Revogada'}
                              </span>
                            </td>
                            <td className="py-3 px-4 font-mono text-xs tabular-nums text-zinc-500 text-right">
                              {new Date(k.createdAt).toLocaleString('pt-BR')}
                            </td>
                            <td className="py-3 px-4 text-right">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => copyText(k.code)}
                                  className="p-1.5 rounded-md border border-zinc-800 hover:bg-zinc-800 text-zinc-300 cursor-pointer"
                                  title="Copiar chave"
                                >
                                  {copiedCode === k.code ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                {k.status === 'active' && (
                                  <button
                                    type="button"
                                    onClick={() => handleRevokeKey(k.code)}
                                    className="p-1.5 rounded-md border border-zinc-800 hover:bg-red-950/50 text-zinc-400 hover:text-red-400 cursor-pointer"
                                    title="Revogar chave"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                        {data?.keys.length === 0 && (
                          <tr>
                            <td colSpan={7} className="py-8 text-center text-xs text-zinc-500">
                              Nenhuma chave gerada ainda.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* TAB 3: BOT & OAUTH2 CONFIG */}
              {tab === 'bot' && data && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <form
                    onSubmit={handleSaveBotConfig}
                    className="lg:col-span-7 rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-5"
                  >
                    <div className="space-y-1">
                      <h3 className="text-lg font-semibold text-zinc-100">
                        Credenciais do Bot &amp; Discord (100% pelo Painel)
                      </h3>
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        Não é necessário configurar variáveis no Cloudflare ou .env! Cole o{' '}
                        <strong className="text-zinc-200">Bot Token</strong> do Discord e clique em{' '}
                        <strong className="text-zinc-200">Salvar e Conectar Bot</strong>. O Application ID (Client ID)
                        e a Public Key são detectados e salvos automaticamente no banco de dados SQLite interno.
                      </p>
                    </div>

                    <div className="space-y-4">
                      <div className="space-y-1.5">
                        <label className="block text-xs text-zinc-300">
                          Bot Token{' '}
                          {data.config.envOverrides.botToken && (
                            <span className="font-mono text-emerald-400 ml-2">
                              Ativo via Secrets
                            </span>
                          )}
                          {!data.config.envOverrides.botToken && data.config.hasBotToken && (
                            <span className="font-mono text-zinc-500 ml-2">
                              Atual: {data.config.botTokenHint}
                            </span>
                          )}
                        </label>
                        <input
                          type="password"
                          value={botTokenInput}
                          onChange={(e) => setBotTokenInput(e.target.value)}
                          placeholder={
                            data.config.hasBotToken
                              ? 'Deixe em branco para manter o token atual'
                              : 'Cole o Bot Token do Discord Developer Portal'
                          }
                          className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-red-500 focus:outline-none font-mono text-xs text-zinc-100 placeholder:text-zinc-600"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="block text-xs text-zinc-300">
                            Client ID{' '}
                            {data.config.envOverrides.clientId && (
                              <span className="font-mono text-emerald-400 ml-1">
                                (Secrets)
                              </span>
                            )}
                          </label>
                          <input
                            type="text"
                            value={clientIdInput}
                            onChange={(e) => setClientIdInput(e.target.value)}
                            placeholder="Application / Client ID"
                            className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-red-500 focus:outline-none font-mono text-xs text-zinc-100 placeholder:text-zinc-600"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <label className="block text-xs text-zinc-300">
                            Client Secret{' '}
                            {data.config.envOverrides.clientSecret ? (
                              <span className="font-mono text-emerald-400 ml-1">
                                (Secrets)
                              </span>
                            ) : data.config.hasClientSecret ? (
                              <span className="font-mono text-zinc-500 ml-1">
                                ({data.config.clientSecretHint})
                              </span>
                            ) : null}
                          </label>
                          <input
                            type="password"
                            value={clientSecretInput}
                            onChange={(e) => setClientSecretInput(e.target.value)}
                            placeholder={
                              data.config.hasClientSecret
                                ? 'Manter secret atual'
                                : 'Cole o Client Secret'
                            }
                            className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-red-500 focus:outline-none font-mono text-xs text-zinc-100 placeholder:text-zinc-600"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="block text-xs text-zinc-300">
                            Servidor Principal
                          </label>
                          {data.guilds.length > 0 ? (
                            <select
                              value={guildIdInput}
                              onChange={(e) => setGuildIdInput(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:border-red-500 focus:outline-none"
                            >
                              <option value="">Selecione um servidor...</option>
                              {data.guilds.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.name} ({g.id})
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={guildIdInput}
                              onChange={(e) => setGuildIdInput(e.target.value)}
                              placeholder="ID do servidor Discord"
                              className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-xs text-zinc-100 placeholder:text-zinc-600"
                            />
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <label className="block text-xs text-zinc-300">
                            Canal de Keys (Opcional para /gerar-key)
                          </label>
                          <input
                            type="text"
                            value={keyChannelInput}
                            onChange={(e) => setKeyChannelInput(e.target.value)}
                            placeholder="Opcional: ID do canal de keys"
                            className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-xs text-zinc-100 placeholder:text-zinc-600"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <button
                        type="submit"
                        disabled={actionBusy}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer"
                      >
                        <Bot className="w-4 h-4" />
                        <span>Salvar e Conectar Bot</span>
                      </button>

                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={handleReconnectBot}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Reconectar Bot</span>
                      </button>
                    </div>
                  </form>

                  {/* OAuth2 Redirect URI, Canais do Bot & Admins */}
                  <div className="lg:col-span-5 space-y-4">
                    {/* Channels Configuration Card */}
                    <div className="rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-4">
                      <div className="space-y-1">
                        <h4 className="text-sm font-semibold text-zinc-100">
                          Canais do Servidor (Log &amp; Pedir Acesso)
                        </h4>
                        <p className="text-xs text-zinc-400 leading-relaxed">
                          Escolha o canal onde o bot enviará os logs de códigos gerados/aceitos e o
                          canal estilizado com emojis personalizados e botão de Pedir Acesso.
                        </p>
                      </div>

                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <label className="block text-xs text-zinc-300">
                            Canal 1 — Log de Códigos &amp; Acessos
                          </label>
                          {data.channels.length > 0 ? (
                            <select
                              value={logChannelInput}
                              onChange={(e) => setLogChannelInput(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:border-red-500 focus:outline-none"
                            >
                              <option value="">Selecione um canal de log...</option>
                              {data.channels.map((ch) => (
                                <option key={ch.id} value={ch.id}>
                                  #{ch.name}
                                  {ch.categoryName ? ` (${ch.categoryName})` : ''}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={logChannelInput}
                              onChange={(e) => setLogChannelInput(e.target.value)}
                              placeholder="ID do canal de log"
                              className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-xs text-zinc-100 placeholder:text-zinc-600"
                            />
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <label className="block text-xs text-zinc-300">
                            Canal 2 — Painel &quot;Pedir Acesso&quot; (Ticket + Normal/VIP)
                          </label>
                          {data.channels.length > 0 ? (
                            <select
                              value={accessPanelChannelInput}
                              onChange={(e) => setAccessPanelChannelInput(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:border-red-500 focus:outline-none"
                            >
                              <option value="">Selecione o canal de Pedir Acesso...</option>
                              {data.channels.map((ch) => (
                                <option key={ch.id} value={ch.id}>
                                  #{ch.name}
                                  {ch.categoryName ? ` (${ch.categoryName})` : ''}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={accessPanelChannelInput}
                              onChange={(e) => setAccessPanelChannelInput(e.target.value)}
                              placeholder="ID do canal de Pedir Acesso"
                              className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-xs text-zinc-100 placeholder:text-zinc-600"
                            />
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 pt-1">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleSaveChannelsOnly()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Salvar Canais</span>
                        </button>

                        <button
                          type="button"
                          disabled={actionBusy || !accessPanelChannelInput || data.bot.status !== 'online'}
                          onClick={() => void handlePublishAccessPanel()}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Publicar Painel de Pedir Acesso</span>
                        </button>
                      </div>
                    </div>

                    <div className="rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                          <ShieldCheck className="w-4 h-4 text-emerald-400" />
                          <span>Administradores (Recebem DMs)</span>
                        </h4>
                        <span className="text-xs font-mono tabular-nums text-zinc-400">
                          {data.admins.length}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        Membros com permissão <strong className="text-zinc-200">Administrador</strong>{' '}
                        em <strong className="text-zinc-200">{data.bot.guildName || 'servidor'}</strong>{' '}
                        recebem automaticamente as fotos na DM com botões de Aprovar e Rejeitar.
                        Convites criados por não-administradores são excluídos com aviso na DM.
                      </p>

                      {data.admins.length === 0 ? (
                        <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-500">
                          Nenhum administrador detectado ou Server Members Intent pendente.
                        </div>
                      ) : (
                        <div className="space-y-2 max-h-48 overflow-y-auto">
                          {data.admins.map((admin) => (
                            <div
                              key={admin.id}
                              className="flex items-center gap-2.5 p-2 rounded-lg bg-zinc-950 border border-zinc-800"
                            >
                              {admin.avatarUrl ? (
                                <img
                                  src={admin.avatarUrl}
                                  alt={admin.username}
                                  referrerPolicy="no-referrer"
                                  className="w-7 h-7 rounded-full border border-zinc-700"
                                />
                              ) : (
                                <div className="w-7 h-7 rounded-full bg-zinc-800 flex items-center justify-center text-[10px] font-mono text-zinc-300">
                                  AD
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-medium text-zinc-100 truncate">
                                  {admin.displayName}
                                </div>
                                <div className="text-[11px] font-mono text-zinc-500 truncate">
                                  @{admin.username}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-red-900/60 bg-red-950/20 p-6 space-y-4">
                      <div className="flex items-center gap-2 text-red-400 font-semibold text-sm">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>Solução para o erro &quot;redirect_uri de OAuth2 inválido&quot;</span>
                      </div>
                      <p className="text-xs text-zinc-300 leading-relaxed">
                        Se o Discord exibiu erro dizendo <strong className="text-red-300">redirect_uri de OAuth2 inválido</strong>, acesse o{' '}
                        <a
                          href="https://discord.com/developers/applications/1578796992849641492/oauth2"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-red-400 underline hover:text-red-300"
                        >
                          Discord Developer Portal → OAuth2 → Redirects
                        </a>{' '}
                        e adicione <strong>exatamente</strong> esta URL:
                      </p>
                      <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-2">
                        <code className="font-mono text-xs text-emerald-400 break-all select-all">
                          {data.config.oauthCallbackUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => copyText(data.config.oauthCallbackUrl)}
                          className="p-1.5 rounded-md border border-zinc-800 hover:bg-zinc-800 text-zinc-300 shrink-0 cursor-pointer"
                          title="Copiar Redirect URI"
                        >
                          {copiedCode === data.config.oauthCallbackUrl ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-4">
                      <h4 className="text-sm font-semibold text-zinc-100">
                        URLs para Discord Developer Portal
                      </h4>
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <p className="text-xs text-zinc-400 leading-relaxed">
                            1. Em <strong className="text-zinc-200">OAuth2 → Redirects</strong>:
                          </p>
                          <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-2">
                            <code className="font-mono text-xs text-zinc-200 break-all">
                              {data.config.oauthCallbackUrl}
                            </code>
                            <button
                              type="button"
                              onClick={() => copyText(data.config.oauthCallbackUrl)}
                              className="p-1.5 rounded-md border border-zinc-800 hover:bg-zinc-800 text-zinc-300 shrink-0 cursor-pointer"
                            >
                              {copiedCode === data.config.oauthCallbackUrl ? (
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {data.config.interactionsEndpointUrl && (
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs text-zinc-400 leading-relaxed">
                                2. Em{' '}
                                <strong className="text-zinc-200">
                                  General Information → Interactions Endpoint URL
                                </strong>
                                :
                              </p>
                              <span
                                className={`text-[11px] font-mono ${
                                  data.config.interactionsEndpointSynced
                                    ? 'text-emerald-400'
                                    : 'text-amber-400'
                                }`}
                              >
                                {data.config.interactionsEndpointSynced
                                  ? 'Ativo no Discord'
                                  : 'Pendente no Discord'}
                              </span>
                            </div>
                            <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-2">
                              <code className="font-mono text-xs text-zinc-200 break-all">
                                {data.config.interactionsEndpointUrl}
                              </code>
                              <button
                                type="button"
                                onClick={() => copyText(data.config.interactionsEndpointUrl!)}
                                className="p-1.5 rounded-md border border-zinc-800 hover:bg-zinc-800 text-zinc-300 shrink-0 cursor-pointer"
                              >
                                {copiedCode === data.config.interactionsEndpointUrl ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                            {!data.config.interactionsEndpointSynced && data.bot.status === 'online' && (
                              <p className="text-[11px] text-amber-300/90 leading-relaxed">
                                {data.config.discordInteractionsUrl
                                  ? `URL atual no Discord: ${data.config.discordInteractionsUrl}. `
                                  : 'O Discord ainda não tem a Interactions Endpoint URL salva. '}
                                Clique em <strong>Reconectar Bot</strong> para sincronizar ou cole a URL acima manualmente em{' '}
                                <strong className="text-zinc-200">General Information → Interactions Endpoint URL</strong> no Discord Developer Portal.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-3 text-xs text-zinc-400 leading-relaxed">
                      <div className="flex items-center gap-2 text-zinc-200 font-semibold text-sm">
                        <ShieldAlert className="w-4 h-4 text-red-400" />
                        <span>Permissões do Bot no Discord &amp; Cloudflare</span>
                      </div>
                      <p>
                        1. No Discord Developer Portal, ative{' '}
                        <strong className="text-zinc-200">Server Members Intent</strong> para
                        detectar administradores, entradas e criadores de convite.
                      </p>
                      <p>
                        2. Dê ao cargo do bot as permissões{' '}
                        <strong className="text-zinc-200">Criar Convite</strong>,{' '}
                        <strong className="text-zinc-200">Gerenciar Servidor</strong>,{' '}
                        <strong className="text-zinc-200">Gerenciar Canais</strong>,{' '}
                        <strong className="text-zinc-200">Gerenciar Emojis</strong> e{' '}
                        <strong className="text-zinc-200">Banir Membros</strong>.
                      </p>
                      <p>
                        3. No <strong className="text-zinc-200">Cloudflare Workers</strong>, todo o
                        sistema (site, banco SQLite, upload de fotos e API do bot) roda nativamente
                        via <code className="font-mono text-zinc-300">wrangler.jsonc</code>.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: AUDIT LOGS */}
              {tab === 'logs' && (
                <div className="rounded-xl border border-zinc-800 bg-[#111114] divide-y divide-zinc-800/70">
                  {(data?.logs || []).map((log) => (
                    <div
                      key={log.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="text-zinc-200">{log.message}</div>
                        <div className="text-zinc-500">
                          Ator: {log.actor} · Tipo: <span className="font-mono">{log.type}</span>
                        </div>
                      </div>
                      <div className="font-mono text-zinc-500 tabular-nums shrink-0">
                        {new Date(log.createdAt).toLocaleString('pt-BR')}
                      </div>
                    </div>
                  ))}
                  {data?.logs.length === 0 && (
                    <div className="p-8 text-center text-xs text-zinc-500">
                      Nenhum evento registrado ainda.
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Image Lightbox */}
      {zoomFilename && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setZoomFilename(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setZoomFilename(null)}
              className="absolute -top-10 right-0 p-2 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            <ProtectedImage
              filename={zoomFilename}
              alt="Prova ampliada"
              adminToken={adminToken}
              className="max-h-[85vh] w-auto rounded-xl border border-zinc-800 object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
