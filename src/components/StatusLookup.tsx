import { useState } from 'react';
import { AlertCircle, Search } from 'lucide-react';
import { apiFetchJson } from '../lib/api';
import { formatStatusLabel, type SessionStatus } from '../types';

interface LookupResult {
  id: string;
  keyCode: string;
  tier?: 'normal' | 'vip';
  status: SessionStatus;
  proofCount: number;
  requiredProofs?: number;
  discordConnected: boolean;
  discordUsername: string | null;
  dmError: string | null;
  inviteDeleted: boolean;
  rejectReason: string | null;
  banReason: string | null;
  updatedAt: string;
}

export function StatusLookup() {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LookupResult | null>(null);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);
    if (!query.trim()) {
      setError('Digite a chave de acesso (S4T-... / VIP-...) ou o ID da sessão.');
      return;
    }

    setLoading(true);
    try {
      const { res, data } = await apiFetchJson<{ session?: LookupResult; error?: string }>(
        '/api/sessions/status-lookup',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: query.trim() }),
        },
      );
      if (!res.ok || !data.session) {
        throw new Error(data.error || 'Sessão não encontrada.');
      }
      setResult(data.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao consultar sessão.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="max-w-2xl mx-auto py-8 space-y-6">
      <div className="space-y-2">
        <div className="text-xs text-zinc-400">Consulta Pública</div>
        <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-100">
          Verificar Status da Sessão
        </h2>
        <p className="text-sm text-zinc-400">
          Informe sua chave de acesso ou o identificador da sessão para acompanhar a análise.
        </p>
      </div>

      <form onSubmit={handleLookup} className="flex flex-col sm:flex-row gap-3">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="S4T-XXXX-XXXX-XXXX ou VIP-XXXX-XXXX-XXXX"
          className="flex-1 px-4 py-3 rounded-lg bg-[#111114] border border-zinc-800 focus:border-red-500 focus:outline-none font-mono text-sm text-zinc-100 placeholder:text-zinc-600"
        />
        <button
          type="submit"
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Search className="w-4 h-4" />
          <span>{loading ? 'Consultando...' : 'Consultar'}</span>
        </button>
      </form>

      {error && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-red-900/60 bg-red-950/30 text-sm text-red-200">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {result && (
        <div className="rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-zinc-800/80">
            <div>
              <div className="text-xs text-zinc-500">
                Chave {result.tier === 'vip' ? '· Membro VIP' : '· Membro Normal'}
              </div>
              <div className="font-mono text-base font-semibold text-zinc-100">{result.keyCode}</div>
            </div>
            <div className="text-right">
              <div className="text-xs text-zinc-500">Status</div>
              <div className="text-sm font-semibold text-red-400">
                {formatStatusLabel(result.status)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
            <div>
              <div className="text-xs text-zinc-500">Imagens enviadas</div>
              <div className="font-mono text-zinc-200 tabular-nums mt-0.5">
                {result.proofCount}/{result.requiredProofs || (result.tier === 'vip' ? 6 : 5)}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Discord vinculado</div>
              <div className="text-zinc-200 mt-0.5 truncate">
                {result.discordConnected ? result.discordUsername || 'Conectado' : 'Pendente'}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Última atualização</div>
              <div className="font-mono text-xs text-zinc-300 tabular-nums mt-1">
                {new Date(result.updatedAt).toLocaleString('pt-BR')}
              </div>
            </div>
          </div>

          {result.dmError && (
            <p className="text-xs text-amber-300 pt-2">Aviso DM: {result.dmError}</p>
          )}
          {result.rejectReason && (
            <p className="text-xs text-red-300 pt-2">Motivo da recusa: {result.rejectReason}</p>
          )}
          {result.banReason && (
            <p className="text-xs text-red-300 pt-2">Bloqueio: {result.banReason}</p>
          )}
        </div>
      )}
    </section>
  );
}
