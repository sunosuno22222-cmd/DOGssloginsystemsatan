import { useEffect, useState } from 'react';
import { AlertCircle, KeyRound, Lock, X } from 'lucide-react';
import { apiFetchJson } from '../lib/api';

interface AdminAuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (token: string) => void;
}

export function AdminAuthModal({
  open,
  onClose,
  onAuthenticated,
}: AdminAuthModalProps) {
  const [passkeyConfigured, setPasskeyConfigured] = useState<boolean | null>(null);
  const [passkey, setPasskey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPasskey('');
    void apiFetchJson<{ passkeyConfigured?: boolean; error?: string }>('/api/admin/status')
      .then(({ res, data }) => {
        if (!res.ok) {
          throw new Error(data.error || 'Falha ao consultar status do servidor.');
        }
        setPasskeyConfigured(Boolean(data.passkeyConfigured));
      })
      .catch((err) => {
        setPasskeyConfigured(true);
        if (err instanceof Error && err.message) {
          setError(err.message);
        }
      });
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!passkey.trim()) {
      setError('Digite a chave de acesso administrativa.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = passkeyConfigured ? '/api/admin/login' : '/api/admin/claim';
      const { res, data } = await apiFetchJson<{ token?: string; error?: string }>(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passkey: passkey.trim() }),
      });
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Chave inválida.');
      }
      setPasskey('');
      onAuthenticated(data.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na autenticação.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-modal-title"
    >
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src="/src/assets/images/emblem_satan_seal_1796485500884.jpg"
              alt="s4Tan"
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-lg object-cover border border-zinc-800"
            />
            <div>
              <h2 id="admin-modal-title" className="text-lg font-semibold text-zinc-100">
                {passkeyConfigured === false
                  ? 'Configurar Chave Admin'
                  : 'Painel Administrativo s4Tan'}
              </h2>
              <p className="text-xs text-zinc-400">
                {passkeyConfigured === false
                  ? 'Primeiro acesso: defina a chave mestre do painel.'
                  : 'Insira a chave administrativa para gerenciar o bot.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg border border-red-900/60 bg-red-950/30 text-xs text-red-200">
            <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="admin-key-input" className="block text-xs font-medium text-zinc-300">
              {passkeyConfigured === false ? 'Nova Chave Admin (mín. 6 caracteres)' : 'Chave ADM'}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="admin-key-input"
                type="password"
                autoFocus
                value={passkey}
                onChange={(e) => setPasskey(e.target.value)}
                placeholder="Digite sua chave..."
                className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-red-500 focus:outline-none font-mono text-sm text-zinc-100 placeholder:text-zinc-600"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || passkeyConfigured === null}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer"
          >
            <KeyRound className="w-4 h-4" />
            <span>
              {submitting
                ? 'Validando...'
                : passkeyConfigured === false
                  ? 'Salvar Chave e Entrar'
                  : 'Entrar no Painel'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
