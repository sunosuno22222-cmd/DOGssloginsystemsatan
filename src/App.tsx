import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { AdminAuthModal } from './components/AdminAuthModal';
import { AdminDashboard } from './components/AdminDashboard';
import { LandingGuide } from './components/LandingGuide';
import { SelfKeySection } from './components/SelfKeySection';
import { SessionPortal } from './components/SessionPortal';
import { StatusLookup } from './components/StatusLookup';
import { apiFetchJson } from './lib/api';
import {
  redeemDiscordActivationCode,
  type DiscordAuthActivation,
} from './lib/discordOAuth';
import type { CandidateSession, DiscordUserSummary } from './types';

type ActiveView = 'guide' | 'session' | 'self_key' | 'status';

export default function App() {
  const [view, setView] = useState<ActiveView>('guide');
  const [initialHomeMode, setInitialHomeMode] = useState<'enter' | 'create'>('enter');
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [showAdminView, setShowAdminView] = useState(false);

  const [prefillKey, setPrefillKey] = useState('');
  const [connectedDiscord, setConnectedDiscord] = useState<{
    user: DiscordUserSummary;
    discordToken: string;
  } | null>(null);
  const [activationNotice, setActivationNotice] = useState(false);
  const [oauthErrorNotice, setOauthErrorNotice] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<CandidateSession | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);

  const handleDiscordActivated = useCallback((activation: DiscordAuthActivation) => {
    setConnectedDiscord({
      user: activation.user,
      discordToken: activation.discordToken,
    });
    setOauthErrorNotice(null);
    setActivationNotice(true);
  }, []);

  // Automatically redeem Discord OAuth callback return (?dc_auto=... or ?dc_error=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const dcAuto = params.get('dc_auto') || params.get('dc_code');
    const dcMode = params.get('dc_mode');
    const dcError = params.get('dc_error');
    if (!dcAuto && !dcError) return;
    window.history.replaceState({}, '', window.location.pathname);

    if (dcError) {
      setOauthErrorNotice(dcError);
      return;
    }

    if (!dcAuto) return;
    void redeemDiscordActivationCode({ code: dcAuto })
      .then((activation) => {
        handleDiscordActivated(activation);
        if (activation.session && activation.clientToken) {
          setPrefillKey(activation.session.keyCode);
          setActiveSession(activation.session);
          setSessionToken(activation.clientToken);
          setView('session');
        } else if (activation.purpose === 'self_key' || dcMode === 'self_key') {
          setInitialHomeMode('create');
          setView('guide');
        } else {
          setView('guide');
        }
      })
      .catch((err) => {
        setOauthErrorNotice(
          err instanceof Error ? err.message : 'Não foi possível concluir o login no Discord.',
        );
      });
  }, [handleDiscordActivated]);

  const logoClickCountRef = useRef(0);
  const logoClickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (logoClickTimerRef.current !== null) {
        window.clearTimeout(logoClickTimerRef.current);
      }
    };
  }, []);

  const handleLogoClick = () => {
    logoClickCountRef.current += 1;
    if (logoClickTimerRef.current !== null) {
      window.clearTimeout(logoClickTimerRef.current);
    }
    if (logoClickCountRef.current >= 10) {
      logoClickCountRef.current = 0;
      logoClickTimerRef.current = null;
      if (adminToken) {
        setShowAdminView(true);
      } else {
        setAdminModalOpen(true);
      }
      return;
    }
    logoClickTimerRef.current = window.setTimeout(() => {
      logoClickCountRef.current = 0;
      logoClickTimerRef.current = null;
    }, 4000);
  };

  const handleAdminAuthenticated = (token: string) => {
    setAdminToken(token);
    setAdminModalOpen(false);
    setShowAdminView(true);
  };

  const handleOpenKeyDirectly = async (keyCode: string) => {
    const { res, data } = await apiFetchJson<{
      session?: CandidateSession;
      clientToken?: string;
      error?: string;
    }>('/api/sessions/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyCode }),
    });
    if (!res.ok || !data.session || !data.clientToken) {
      throw new Error(data.error || 'Chave inválida.');
    }
    let latestSession = data.session;
    if (connectedDiscord?.discordToken && !latestSession.discordUserId) {
      const { res: linkRes, data: linked } = await apiFetchJson<{
        session?: CandidateSession;
      }>(`/api/sessions/${latestSession.id}/connect-discord`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-session-token': data.clientToken,
        },
        body: JSON.stringify({ discordToken: connectedDiscord.discordToken }),
      });
      if (linkRes.ok && linked.session) {
        latestSession = linked.session;
      }
    }
    setPrefillKey(keyCode);
    setActiveSession(latestSession);
    setSessionToken(data.clientToken);
    setView('session');
  };

  const handleUseGeneratedKey = async (
    keyCode: string,
    discordConn: { user: DiscordUserSummary; discordToken: string },
  ) => {
    setPrefillKey(keyCode);
    setConnectedDiscord(discordConn);
    try {
      const { res, data } = await apiFetchJson<{
        session?: CandidateSession;
        clientToken?: string;
      }>('/api/sessions/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keyCode }),
      });
      if (res.ok && data.session && data.clientToken) {
        let latestSession = data.session;
        const { res: linkRes, data: linked } = await apiFetchJson<{
          session?: CandidateSession;
        }>(`/api/sessions/${latestSession.id}/connect-discord`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': data.clientToken,
          },
          body: JSON.stringify({ discordToken: discordConn.discordToken }),
        });
        if (linkRes.ok && linked.session) {
          latestSession = linked.session;
        }
        setActiveSession(latestSession);
        setSessionToken(data.clientToken);
        setView('session');
        return;
      }
    } catch {
      // Fallback to session screen prefilled
    }
    setActiveSession(null);
    setSessionToken(null);
    setView('session');
  };

  if (showAdminView && adminToken) {
    return (
      <AdminDashboard
        adminToken={adminToken}
        onExitAdmin={() => setShowAdminView(false)}
        onSessionExpired={() => {
          setAdminToken(null);
          setShowAdminView(false);
          setAdminModalOpen(true);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-[#09090B]/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand Wordmark (clicking opens Admin key prompt) */}
          <button
            type="button"
            onClick={handleLogoClick}
            title="s4Tan login"
            className="flex items-center gap-2.5 text-lg font-semibold tracking-tight text-zinc-50 hover:text-red-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <img
              src="/src/assets/images/emblem_satan_seal_1796485500884.jpg"
              alt="Logo s4Tan"
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-md object-cover border border-zinc-800"
            />
            <span>s4Tan login</span>
          </button>

          {/* Zone 2: 4 clean single-line text nav links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-400">
            <button
              type="button"
              onClick={() => setView('guide')}
              className={`hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'guide' ? 'text-zinc-100 underline underline-offset-8 decoration-red-500' : ''
              }`}
            >
              Início
            </button>
            <button
              type="button"
              onClick={() => setView('session')}
              className={`hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'session' ? 'text-zinc-100 underline underline-offset-8 decoration-red-500' : ''
              }`}
            >
              Colocar Chave
            </button>
            <button
              type="button"
              onClick={() => setView('self_key')}
              className={`hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'self_key' ? 'text-zinc-100 underline underline-offset-8 decoration-red-500' : ''
              }`}
            >
              Criar Chave
            </button>
            <button
              type="button"
              onClick={() => setView('status')}
              className={`hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'status' ? 'text-zinc-100 underline underline-offset-8 decoration-red-500' : ''
              }`}
            >
              Status
            </button>
          </nav>

          {/* Zone 3: Primary action OR connected Discord user profile */}
          <div className="shrink-0">
            {connectedDiscord ? (
              <div className="flex items-center gap-2.5">
                {connectedDiscord.user.avatar ? (
                  <img
                    src={connectedDiscord.user.avatar}
                    alt={connectedDiscord.user.username}
                    referrerPolicy="no-referrer"
                    className="w-7 h-7 rounded-full border border-zinc-700"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-zinc-800 flex items-center justify-center font-mono text-[10px] text-zinc-200">
                    DC
                  </div>
                )}
                <span className="text-xs font-medium text-zinc-100 max-w-[140px] truncate whitespace-nowrap">
                  {connectedDiscord.user.username}
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setView('session')}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Abrir Sessão
              </button>
            )}
          </div>
        </div>

        {/* Mobile navigation row */}
        <nav className="flex md:hidden items-center justify-around border-t border-zinc-800/70 px-3 py-2 text-xs text-zinc-400">
          <button
            type="button"
            onClick={() => setView('guide')}
            className={`whitespace-nowrap shrink-0 py-1 ${view === 'guide' ? 'text-zinc-100 font-medium' : ''}`}
          >
            Início
          </button>
          <button
            type="button"
            onClick={() => setView('session')}
            className={`whitespace-nowrap shrink-0 py-1 ${view === 'session' ? 'text-zinc-100 font-medium' : ''}`}
          >
            Colocar Chave
          </button>
          <button
            type="button"
            onClick={() => setView('self_key')}
            className={`whitespace-nowrap shrink-0 py-1 ${view === 'self_key' ? 'text-zinc-100 font-medium' : ''}`}
          >
            Criar Chave
          </button>
          <button
            type="button"
            onClick={() => setView('status')}
            className={`whitespace-nowrap shrink-0 py-1 ${view === 'status' ? 'text-zinc-100 font-medium' : ''}`}
          >
            Status
          </button>
        </nav>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        {oauthErrorNotice && (
          <div className="max-w-3xl mx-auto flex items-center justify-between gap-4 px-4 py-3 rounded-xl border border-red-900/60 bg-red-950/30 text-sm text-red-200">
            <div className="flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{oauthErrorNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setOauthErrorNotice(null)}
              className="text-xs text-red-300/80 hover:text-red-100 cursor-pointer"
            >
              Fechar
            </button>
          </div>
        )}

        {activationNotice && connectedDiscord && (
          <div className="max-w-3xl mx-auto flex items-center justify-between gap-4 px-4 py-3 rounded-xl border border-emerald-900/60 bg-emerald-950/25 text-sm text-emerald-200">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Conta ativada com sucesso:{' '}
                <strong className="text-zinc-100">{connectedDiscord.user.username}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActivationNotice(false)}
              className="text-xs text-emerald-300/80 hover:text-emerald-100 cursor-pointer"
            >
              Fechar
            </button>
          </div>
        )}

        {view === 'guide' && (
          <LandingGuide
            initialMode={initialHomeMode}
            connectedDiscord={connectedDiscord}
            onDiscordActivated={handleDiscordActivated}
            onSubmitKey={handleOpenKeyDirectly}
            onUseGeneratedKey={handleUseGeneratedKey}
            onGoStatus={() => setView('status')}
          />
        )}

        {view === 'session' && (
          <SessionPortal
            initialKeyCode={prefillKey}
            preconnectedDiscord={connectedDiscord}
            activeSession={activeSession}
            sessionToken={sessionToken}
            onDiscordActivated={handleDiscordActivated}
            onSessionChange={(session, token) => {
              setActiveSession(session);
              setSessionToken(token);
            }}
          />
        )}

        {view === 'self_key' && (
          <SelfKeySection
            connectedDiscord={connectedDiscord}
            onDiscordActivated={handleDiscordActivated}
            onUseKeyInSession={handleUseGeneratedKey}
          />
        )}

        {view === 'status' && <StatusLookup />}
      </main>

      <footer className="border-t border-zinc-800/80 py-6">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-zinc-500">
          <span>s4Tan login</span>
          <span>Verificação por chave e plaquinhas</span>
        </div>
      </footer>

      <AdminAuthModal
        open={adminModalOpen}
        onClose={() => setAdminModalOpen(false)}
        onAuthenticated={handleAdminAuthenticated}
      />
    </div>
  );
}
