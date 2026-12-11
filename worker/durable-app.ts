import {
  hashPasskey,
  randomHex,
  randomUuid,
  signPayload,
  verifyConstantTimeText,
  verifyDiscordEd25519,
  verifyPasskeyHash,
  verifySignedPayload,
} from './crypto.ts';
import {
  banMemberRest,
  createSingleUseInviteRest,
  discordRest,
  ensureGuildCustomEmojisRest,
  fetchBotIdentityAndVerifyKey,
  fetchGuildInvitesRest,
  fetchGuildMembersRest,
  fmtEmoji,
  invalidateInviteAndCleanupDmRest,
  isUserGuildAdminRest,
  listBotGuildsRest,
  listGuildAdminsRest,
  listGuildTextChannelsRest,
  memberHasAdminRole,
  publishAccessPanelRest,
  registerSlashCommandsRest,
  resolveInviteChannelRest,
  sendChannelMessageRest,
  sendDmRest,
  sendServerLogRest,
  syncInteractionsEndpointRest,
} from './discord-rest.ts';
import type {
  AccessKeyRecord,
  AccessTier,
  BotConfigStored,
  DatabaseSchema,
  DurableObjectState,
  KeySource,
  LogType,
  ProofSlotKey,
  SecurityLog,
  VerificationSession,
  WorkerEnv,
} from './types.ts';

interface AdminTokenPayload {
  kind: 'admin';
  iat: number;
  exp: number;
}

interface OAuthStatePayload {
  kind: 'oauth_state';
  purpose: 'self_key' | 'session';
  sessionId: string | null;
  redirectUri: string;
  returnOrigin?: string;
  nonce: string;
  exp: number;
}

interface DiscordProofTokenPayload {
  kind: 'discord_oauth';
  discordUserId: string;
  discordUsername: string;
  discordAvatar: string | null;
  exp: number;
}

interface ProofSlotMeta {
  slot: ProofSlotKey;
  title: string;
}

const PLAQUINHA_SLOTS: ReadonlyArray<ProofSlotMeta> = [
  { slot: 'dog_satan', title: 'Plaquinha 1 — dog Satan' },
  { slot: 'zenith_s4tan', title: 'Plaquinha 2 — zenith s4Tan' },
  { slot: 'nd_s4tan', title: 'Plaquinha 3 — nd s4Tan' },
  { slot: 'lilith_s4tan', title: 'Plaquinha 4 — lilith s4Tan' },
];

const NORMAL_PROOF_SLOTS: ReadonlyArray<ProofSlotMeta> = [
  { slot: 'bw', title: 'Foto 1 — BW' },
  ...PLAQUINHA_SLOTS,
];

const VIP_PROOF_SLOTS: ReadonlyArray<ProofSlotMeta> = [
  { slot: 'bw_corte_1', title: 'Foto 1 — BW Corte 1 (VIP)' },
  { slot: 'bw_corte_2', title: 'Foto 2 — BW Corte 2 (VIP)' },
  ...PLAQUINHA_SLOTS,
];

function getProofSlotsForTier(tier: AccessTier): ReadonlyArray<ProofSlotMeta> {
  return tier === 'vip' ? VIP_PROOF_SLOTS : NORMAL_PROOF_SLOTS;
}

const ALLOWED_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const CHUNK_SIZE = 512 * 1024;
export const DEFAULT_ADMIN_PASSKEY = 'laladulol123A@';
export const DEFAULT_CLIENT_ID = '1578796992849641492';
export const DEFAULT_CLOUDFLARE_ORIGIN = 'https://s4tanlogin.blublucacinhalaranja.workers.dev';

function cleanEnvSecret(value: string | undefined): string {
  const trimmed = (value || '').trim();
  if (!trimmed || trimmed.startsWith('MY_DISCORD_')) return '';
  return trimmed;
}

function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 6) return '••••••';
  return `••••••••${value.slice(-4)}`;
}

function createInitialDb(): DatabaseSchema {
  return {
    keys: [],
    sessions: [],
    logs: [],
    botConfig: {
      botToken: '',
      clientId: '',
      clientSecret: '',
      publicKey: '',
      guildId: '',
      keyChannelId: '',
      logChannelId: '',
      accessPanelChannelId: '',
      publicSiteUrl: '',
    },
    adminPasskeyHash: null,
    pendingDiscordCodes: [],
    ticketChannels: [],
    knownInviteUses: {},
  };
}

function sanitizeSessionForCandidate(session: VerificationSession) {
  return {
    id: session.id,
    keyCode: session.keyCode,
    tier: session.tier,
    status: session.status,
    proofs: Object.values(session.proofs)
      .filter(Boolean)
      .map((p) => ({
        slot: p!.slot,
        label: p!.label,
        filename: p!.filename,
        size: p!.size,
        uploadedAt: p!.uploadedAt,
      })),
    discordUserId: session.discordUserId,
    discordUsername: session.discordUsername,
    discordAvatar: session.discordAvatar,
    dmError: session.dmError,
    inviteDeleted: session.inviteDeleted,
    rejectReason: session.rejectReason,
    banReason: session.banReason,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

function isAllowedPublicOrigin(rawOrigin: string | undefined, requestUrl: URL): boolean {
  if (!rawOrigin) return false;
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      parsed.origin === requestUrl.origin ||
      parsed.origin === DEFAULT_CLOUDFLARE_ORIGIN ||
      (parsed.protocol === 'https:' &&
        (host.endsWith('.workers.dev') ||
          host.endsWith('.pages.dev') ||
          host.endsWith('.run.app') ||
          host.endsWith('.onrender.com')))
    );
  } catch {
    return false;
  }
}

function getAllowedCallbackUrl(requestedOrigin: string | undefined, request: Request): string {
  const reqUrl = new URL(request.url);
  const candidates = [
    requestedOrigin,
    request.headers.get('x-public-origin') || undefined,
    (() => {
      const fHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
      if (!fHost) return undefined;
      const fProto = (
        request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https'
      ).toLowerCase();
      return `${fProto}://${fHost}`;
    })(),
    reqUrl.origin,
    DEFAULT_CLOUDFLARE_ORIGIN,
  ];

  for (const candidate of candidates) {
    if (candidate && isAllowedPublicOrigin(candidate, reqUrl)) {
      return `${new URL(candidate).origin}/auth/callback`;
    }
  }
  return `${reqUrl.origin}/auth/callback`;
}

export class S4TanDurableObject {
  private ctx: DurableObjectState;
  private env: WorkerEnv;
  private schemaReady = false;
  private cachedBotMeta: {
    checkedAt: number;
    tokenHash: string;
    status: 'unconfigured' | 'online' | 'error';
    botTag: string | null;
    botUserId: string | null;
    applicationId: string | null;
    verifyKey: string | null;
    interactionsEndpointUrl: string | null;
    lastError: string | null;
  } | null = null;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    this.ctx = ctx;
    this.env = env;
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS app_state (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS proof_files (
        filename TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS proof_chunks (
        filename TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (filename, chunk_index)
      );
    `);
    this.schemaReady = true;
  }

  private getDb(): DatabaseSchema {
    this.ensureSchema();
    const rows = this.ctx.storage.sql
      .exec<{ json: string }>('SELECT json FROM app_state WHERE id = ?', 'main')
      .toArray();
    if (rows.length === 0) {
      const initial = createInitialDb();
      this.saveDb(initial);
      return initial;
    }
    try {
      const parsed = JSON.parse(rows[0].json) as Partial<DatabaseSchema>;
      const base = createInitialDb();
      return {
        keys: Array.isArray(parsed.keys)
          ? parsed.keys.map((k) => ({ ...k, tier: k.tier === 'vip' ? 'vip' : 'normal' }))
          : base.keys,
        sessions: Array.isArray(parsed.sessions)
          ? parsed.sessions.map((s) => ({ ...s, tier: s.tier === 'vip' ? 'vip' : 'normal' }))
          : base.sessions,
        logs: Array.isArray(parsed.logs) ? parsed.logs : base.logs,
        botConfig: { ...base.botConfig, ...(parsed.botConfig || {}) },
        adminPasskeyHash:
          typeof parsed.adminPasskeyHash === 'string' ? parsed.adminPasskeyHash : null,
        pendingDiscordCodes: Array.isArray(parsed.pendingDiscordCodes)
          ? parsed.pendingDiscordCodes
          : [],
        ticketChannels: Array.isArray(parsed.ticketChannels) ? parsed.ticketChannels : [],
        signingSecret:
          typeof parsed.signingSecret === 'string' && parsed.signingSecret
            ? parsed.signingSecret
            : undefined,
        knownInviteUses:
          parsed.knownInviteUses && typeof parsed.knownInviteUses === 'object'
            ? parsed.knownInviteUses
            : {},
      };
    } catch {
      const fresh = createInitialDb();
      this.saveDb(fresh);
      return fresh;
    }
  }

  private saveDb(db: DatabaseSchema): void {
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO app_state (id, json) VALUES (?, ?)',
      'main',
      JSON.stringify(db),
    );
  }

  private getSigningSecret(): string {
    const envSecret = (this.env.SESSION_SECRET || '').trim();
    if (envSecret) return envSecret;
    const db = this.getDb();
    if (!db.signingSecret) {
      db.signingSecret = randomHex(32);
      this.saveDb(db);
    }
    return db.signingSecret;
  }

  private getEffectiveBotConfig(): BotConfigStored {
    const db = this.getDb();
    return {
      botToken:
        cleanEnvSecret(this.env.DISCORD_BOT_TOKEN) ||
        cleanEnvSecret(this.env.BOT_TOKEN) ||
        (db.botConfig.botToken || '').trim(),
      clientId:
        cleanEnvSecret(this.env.DISCORD_CLIENT_ID) ||
        cleanEnvSecret(this.env.CLIENT_ID) ||
        (db.botConfig.clientId || '').trim() ||
        DEFAULT_CLIENT_ID,
      clientSecret:
        cleanEnvSecret(this.env.DISCORD_CLIENT_SECRET) ||
        cleanEnvSecret(this.env.CLIENT_SECRET) ||
        (db.botConfig.clientSecret || '').trim(),
      publicKey:
        cleanEnvSecret(this.env.DISCORD_PUBLIC_KEY) ||
        (db.botConfig.publicKey || '').trim(),
      guildId: (db.botConfig.guildId || '').trim(),
      keyChannelId: (db.botConfig.keyChannelId || '').trim(),
      logChannelId: (db.botConfig.logChannelId || '').trim(),
      accessPanelChannelId: (db.botConfig.accessPanelChannelId || '').trim(),
      publicSiteUrl: (db.botConfig.publicSiteUrl || '').trim() || DEFAULT_CLOUDFLARE_ORIGIN,
    };
  }

  private appendLog(
    type: LogType,
    message: string,
    actor: string,
    sessionId: string | null = null,
  ): SecurityLog {
    const db = this.getDb();
    const entry: SecurityLog = {
      id: randomUuid(),
      type,
      message,
      actor,
      sessionId,
      createdAt: new Date().toISOString(),
    };
    db.logs.unshift(entry);
    if (db.logs.length > 500) {
      db.logs = db.logs.slice(0, 500);
    }
    this.saveDb(db);
    return entry;
  }

  private createAccessKey(params: {
    source: KeySource;
    tier?: AccessTier;
    createdByDiscordId?: string | null;
    createdByDiscordTag?: string | null;
    note?: string;
  }): AccessKeyRecord {
    const tier: AccessTier = params.tier === 'vip' ? 'vip' : 'normal';
    const db = this.getDb();
    const part = () => randomHex(2).toUpperCase();
    let code = `${tier === 'vip' ? 'VIP' : 'S4T'}-${part()}-${part()}-${part()}`;
    while (db.keys.some((k) => k.code === code)) {
      code = `${tier === 'vip' ? 'VIP' : 'S4T'}-${part()}-${part()}-${part()}`;
    }
    const record: AccessKeyRecord = {
      code,
      tier,
      source: params.source,
      createdByDiscordId: params.createdByDiscordId ?? null,
      createdByDiscordTag: params.createdByDiscordTag ?? null,
      note: (params.note || '').trim().slice(0, 120),
      status: 'active',
      sessionId: null,
      createdAt: new Date().toISOString(),
    };
    db.keys.unshift(record);
    this.saveDb(db);
    this.appendLog(
      'key_created',
      `Chave ${record.code} (${tier.toUpperCase()}) gerada (${record.source}).`,
      record.createdByDiscordTag || record.source,
      null,
    );
    return record;
  }

  private storeProofBytes(filename: string, mimeType: string, bytes: Uint8Array): void {
    this.ensureSchema();
    this.ctx.storage.sql.exec('DELETE FROM proof_chunks WHERE filename = ?', filename);
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO proof_files (filename, mime_type, size, created_at) VALUES (?, ?, ?, ?)',
      filename,
      mimeType,
      bytes.byteLength,
      new Date().toISOString(),
    );
    for (let offset = 0, idx = 0; offset < bytes.byteLength; offset += CHUNK_SIZE, idx++) {
      const slice = bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength));
      this.ctx.storage.sql.exec(
        'INSERT INTO proof_chunks (filename, chunk_index, data) VALUES (?, ?, ?)',
        filename,
        idx,
        slice,
      );
    }
  }

  private deleteProofFile(filename: string): void {
    this.ensureSchema();
    this.ctx.storage.sql.exec('DELETE FROM proof_chunks WHERE filename = ?', filename);
    this.ctx.storage.sql.exec('DELETE FROM proof_files WHERE filename = ?', filename);
  }

  private readProofFile(filename: string): { mimeType: string; bytes: Uint8Array } | null {
    this.ensureSchema();
    const meta = this.ctx.storage.sql
      .exec<{ mime_type: string; size: number }>(
        'SELECT mime_type, size FROM proof_files WHERE filename = ?',
        filename,
      )
      .toArray();
    if (meta.length === 0) return null;

    const chunks = this.ctx.storage.sql
      .exec<{ data: ArrayBuffer | Uint8Array }>(
        'SELECT data FROM proof_chunks WHERE filename = ? ORDER BY chunk_index ASC',
        filename,
      )
      .toArray();
    const total = meta[0].size;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const row of chunks) {
      const chunkBytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
      out.set(chunkBytes, offset);
      offset += chunkBytes.byteLength;
    }
    return { mimeType: meta[0].mime_type, bytes: out };
  }

  private async getBotSnapshot(forceRefresh = false): Promise<{
    status: 'unconfigured' | 'online' | 'error';
    botTag: string | null;
    botUserId: string | null;
    applicationId: string | null;
    guildName: string | null;
    guildId: string | null;
    verifyKey: string | null;
    interactionsEndpointUrl: string | null;
    lastError: string | null;
  }> {
    const cfg = this.getEffectiveBotConfig();
    if (!cfg.botToken) {
      return {
        status: 'unconfigured',
        botTag: null,
        botUserId: null,
        applicationId: null,
        guildName: null,
        guildId: null,
        verifyKey: cfg.publicKey || null,
        interactionsEndpointUrl: null,
        lastError: null,
      };
    }

    const tokenSig = cfg.botToken.slice(-12);
    const now = Date.now();
    if (
      !forceRefresh &&
      this.cachedBotMeta &&
      this.cachedBotMeta.tokenHash === tokenSig &&
      now - this.cachedBotMeta.checkedAt < 30_000
    ) {
      const guilds =
        cfg.guildId && this.cachedBotMeta.status === 'online'
          ? await listBotGuildsRest(cfg.botToken)
          : [];
      const selected = guilds.find((g) => g.id === cfg.guildId) || null;
      return {
        status: this.cachedBotMeta.status,
        botTag: this.cachedBotMeta.botTag,
        botUserId: this.cachedBotMeta.botUserId,
        applicationId: this.cachedBotMeta.applicationId,
        guildName: selected?.name || null,
        guildId: selected ? selected.id : cfg.guildId || null,
        verifyKey: cfg.publicKey || this.cachedBotMeta.verifyKey,
        interactionsEndpointUrl: this.cachedBotMeta.interactionsEndpointUrl,
        lastError: this.cachedBotMeta.lastError,
      };
    }

    const identity = await fetchBotIdentityAndVerifyKey(cfg.botToken);
    if (!identity.ok) {
      this.cachedBotMeta = {
        checkedAt: now,
        tokenHash: tokenSig,
        status: 'error',
        botTag: null,
        botUserId: null,
        applicationId: null,
        verifyKey: null,
        interactionsEndpointUrl: null,
        lastError: identity.error,
      };
      return {
        status: 'error',
        botTag: null,
        botUserId: null,
        applicationId: null,
        guildName: null,
        guildId: null,
        verifyKey: cfg.publicKey || null,
        interactionsEndpointUrl: null,
        lastError: identity.error,
      };
    }

    const db = this.getDb();
    let dbDirty = false;
    if (identity.verifyKey && db.botConfig.publicKey !== identity.verifyKey) {
      db.botConfig.publicKey = identity.verifyKey;
      dbDirty = true;
    }
    if (identity.botUserId && db.botConfig.botUserId !== identity.botUserId) {
      db.botConfig.botUserId = identity.botUserId;
      dbDirty = true;
    }
    if (dbDirty) {
      this.saveDb(db);
    }

    this.cachedBotMeta = {
      checkedAt: now,
      tokenHash: tokenSig,
      status: 'online',
      botTag: identity.botTag,
      botUserId: identity.botUserId,
      applicationId: identity.applicationId,
      verifyKey: identity.verifyKey,
      interactionsEndpointUrl: identity.interactionsEndpointUrl,
      lastError: null,
    };

    const guilds = cfg.guildId ? await listBotGuildsRest(cfg.botToken) : [];
    const selected = guilds.find((g) => g.id === cfg.guildId) || null;

    return {
      status: 'online',
      botTag: identity.botTag,
      botUserId: identity.botUserId,
      applicationId: identity.applicationId,
      guildName: selected?.name || null,
      guildId: selected ? selected.id : cfg.guildId || null,
      verifyKey: cfg.publicKey || identity.verifyKey,
      interactionsEndpointUrl: identity.interactionsEndpointUrl,
      lastError: null,
    };
  }

  private async syncBotInteractionsAndCommands(
    publicSiteUrl: string,
    botToken: string,
    appId: string,
    guildId: string,
    currentDiscordUrl: string | null,
  ): Promise<{
    interactionsOk: boolean;
    interactionsError: string | null;
    commandsOk: boolean;
    commandsError: string | null;
  }> {
    const cleanOrigin = (publicSiteUrl || DEFAULT_CLOUDFLARE_ORIGIN).replace(/\/+$/, '');
    const expectedInteractionsUrl = `${cleanOrigin}/api/discord/interactions`;

    let interactionsOk = true;
    let interactionsError: string | null = null;
    if (currentDiscordUrl !== expectedInteractionsUrl) {
      const syncRes = await syncInteractionsEndpointRest(botToken, expectedInteractionsUrl);
      interactionsOk = syncRes.ok;
      interactionsError = syncRes.error || null;
      if (syncRes.ok) {
        this.appendLog(
          'bot_status',
          `Interactions Endpoint URL sincronizada automaticamente no Discord: ${expectedInteractionsUrl}`,
          'Bot',
        );
      } else {
        this.appendLog(
          'bot_status',
          `Aviso ao sincronizar Interactions Endpoint URL no Discord: ${interactionsError}`,
          'Bot',
        );
      }
    }

    const cmdRes = await registerSlashCommandsRest(botToken, appId, guildId);
    if (!cmdRes.ok) {
      this.appendLog(
        'bot_status',
        `Aviso ao registrar comandos slash (/gerar-key, /status-s4tan): ${cmdRes.error || 'erro desconhecido'}`,
        'Bot',
      );
    }

    return {
      interactionsOk,
      interactionsError,
      commandsOk: cmdRes.ok,
      commandsError: cmdRes.error || null,
    };
  }

  private async isAdminRequest(request: Request): Promise<boolean> {
    const auth = request.headers.get('authorization');
    if (!auth || !auth.startsWith('Bearer ')) return false;
    const token = auth.slice(7).trim();
    const payload = await verifySignedPayload<AdminTokenPayload>(token, this.getSigningSecret());
    return Boolean(payload && payload.kind === 'admin');
  }

  private async notifyAdminsNewPendingSession(sessionId: string): Promise<void> {
    const db = this.getDb();
    const session = db.sessions.find((s) => s.id === sessionId);
    if (!session || session.status !== 'pending_review' || !session.discordUserId) return;

    const cfg = this.getEffectiveBotConfig();
    if (!cfg.botToken || !cfg.guildId) {
      if (cfg.botToken && !cfg.guildId) {
        this.appendLog(
          'bot_status',
          `Solicitação ${session.keyCode} aguardando revisão, mas nenhum servidor principal foi selecionado no painel ADM.`,
          'Bot',
          session.id,
        );
      }
      return;
    }

    const admins = await listGuildAdminsRest(cfg.botToken, cfg.guildId);
    if (admins.length === 0) {
      this.appendLog(
        'dm_sent',
        `Nenhum administrador encontrado no servidor para enviar solicitação ${session.keyCode}.`,
        'Bot',
        session.id,
      );
      return;
    }

    const attachments: Array<{ filename: string; mimeType: string; bytes: Uint8Array }> = [];
    let totalBytes = 0;
    for (const proof of Object.values(session.proofs)) {
      if (!proof) continue;
      const fileData = this.readProofFile(proof.filename);
      if (!fileData) continue;
      if (totalBytes + fileData.bytes.byteLength > 23 * 1024 * 1024) continue;
      totalBytes += fileData.bytes.byteLength;
      attachments.push({
        filename: `${proof.slot}_${proof.filename}`,
        mimeType: fileData.mimeType,
        bytes: fileData.bytes,
      });
    }

    const expectedSlots = getProofSlotsForTier(session.tier);
    const tierLabel =
      session.tier === 'vip'
        ? 'Membro VIP (2 BW Corte + 4 plaquinhas)'
        : 'Membro Normal (1 BW + 4 plaquinhas)';
    const guilds = await listBotGuildsRest(cfg.botToken);
    const guildName = guilds.find((g) => g.id === cfg.guildId)?.name || cfg.guildId;

    const payload = {
      embeds: [
        {
          color: 0x2b2d31,
          title:
            session.tier === 'vip'
              ? 'Nova Solicitação VIP — s4Tan'
              : 'Nova Solicitação de Acesso — s4Tan',
          description:
            `Um candidato enviou **${tierLabel}** e conectou o Discord.\n\n` +
            `**Candidato:** ${session.discordUsername || session.discordUserId} (<@${session.discordUserId}>)\n` +
            `**Chave:** \`${session.keyCode}\`\n` +
            `**Tipo:** ${session.tier === 'vip' ? 'VIP (Imune a banimento)' : 'Normal'}\n` +
            `**Servidor:** ${guildName}`,
          fields: [
            { name: 'Discord ID', value: session.discordUserId, inline: true },
            {
              name: 'Imagens',
              value: `${attachments.length}/${expectedSlots.length} anexadas`,
              inline: true,
            },
          ],
          footer: { text: `Sessão: ${session.id}` },
          timestamp: new Date().toISOString(),
        },
      ],
      components: [
        {
          type: 1,
          components: [
            {
              type: 2,
              custom_id: `s4tan_admin_approve:${session.id}`,
              label: 'Aprovar',
              style: 3, // Success
            },
            {
              type: 2,
              custom_id: `s4tan_admin_reject:${session.id}`,
              label: 'Rejeitar',
              style: 4, // Danger
            },
          ],
        },
      ],
    };

    let sentCount = 0;
    for (const admin of admins) {
      const res = await sendDmRest(cfg.botToken, admin.id, payload, attachments);
      if (res.sent) sentCount += 1;
    }

    this.appendLog(
      'dm_sent',
      `Solicitação ${session.keyCode} (${session.tier.toUpperCase()}) enviada com ${attachments.length} imagem(ns) para ${sentCount}/${admins.length} administrador(es).`,
      'Bot',
      session.id,
    );
  }

  private async sendApprovalDm(
    sessionId: string,
  ): Promise<{ sent: boolean; error: string | null }> {
    const db = this.getDb();
    const session = db.sessions.find((s) => s.id === sessionId);
    if (!session) return { sent: false, error: 'Sessão não encontrada.' };
    if (!session.discordUserId) {
      return { sent: false, error: 'Usuário ainda não conectou a conta do Discord.' };
    }

    const cfg = this.getEffectiveBotConfig();
    if (!cfg.botToken) {
      const errMsg = 'Bot Token não configurado.';
      session.dmError = errMsg;
      this.saveDb(db);
      return { sent: false, error: errMsg };
    }

    const proofSummary =
      session.tier === 'vip' ? '2 BW corte + 4 plaquinhas' : '1 BW + 4 plaquinhas';
    const res = await sendDmRest(cfg.botToken, session.discordUserId, {
      embeds: [
        {
          color: 0x2b2d31,
          title:
            session.tier === 'vip' ? 'Entrada VIP Aprovada — s4Tan' : 'Entrada Aprovada — s4Tan',
          description:
            `Sua verificação (${proofSummary}) foi aprovada pela administração.\n\n` +
            `Clique no botão **Pegar Link** abaixo para gerar seu convite único de entrada.\n\n` +
            `**Aviso Anti-Leak:** O convite é excluído automaticamente após sua entrada. Se mais de uma pessoa entrar pelo link, todos os envolvidos são banidos.`,
          footer: { text: `Chave: ${session.keyCode}` },
          timestamp: new Date().toISOString(),
        },
      ],
      components: [
        {
          type: 1,
          components: [
            {
              type: 2,
              custom_id: `s4tan_claim:${session.id}`,
              label: 'Pegar Link',
              style: 4,
            },
          ],
        },
      ],
    });

    if (res.sent) {
      session.status = 'dm_sent';
      session.dmMessageId = res.messageId;
      session.dmError = null;
      session.updatedAt = new Date().toISOString();
      this.saveDb(db);
      this.appendLog(
        'dm_sent',
        `DM de aprovação com botão "Pegar Link" enviada para ${session.discordUsername || session.discordUserId}.`,
        'Bot',
        session.id,
      );
      return { sent: true, error: null };
    }

    const errMsg = `Não foi possível enviar DM (${res.error || 'DM fechada'}).`;
    session.dmError = errMsg;
    session.updatedAt = new Date().toISOString();
    this.saveDb(db);
    this.appendLog(
      'dm_sent',
      `Falha ao enviar DM para ${session.discordUserId}: ${errMsg}`,
      'Bot',
      session.id,
    );
    return { sent: false, error: errMsg };
  }

  private async revokeInviteAndOptionallyBan(
    sessionId: string,
    shouldBan: boolean,
    reason: string,
  ): Promise<void> {
    const db = this.getDb();
    const session = db.sessions.find((s) => s.id === sessionId);
    if (!session) return;

    const cfg = this.getEffectiveBotConfig();
    if (cfg.botToken) {
      await invalidateInviteAndCleanupDmRest(cfg.botToken, session);
      if (shouldBan && cfg.guildId) {
        const toBan = Array.from(
          new Set(
            [...session.joinedUserIds, session.discordUserId].filter((v): v is string => Boolean(v)),
          ),
        );
        for (const uid of toBan) {
          await banMemberRest(cfg.botToken, cfg.guildId, uid, reason);
        }
      }
    }

    if (shouldBan) {
      session.status = 'banned';
      session.banReason = reason;
      session.inviteUrl = null;
      session.inviteDeleted = true;
    }
    session.updatedAt = new Date().toISOString();
    this.saveDb(db);

    if (shouldBan) {
      this.appendLog(
        'anti_leak_ban',
        `Sessão ${session.keyCode} banida: ${reason}`,
        'Admin',
        session.id,
      );
    }
  }

  // Audits guild invites & recent joins (runs via Cron Trigger + on status/overview checks)
  private async auditGuildInvitesAndJoins(): Promise<void> {
    const cfg = this.getEffectiveBotConfig();
    if (!cfg.botToken || !cfg.guildId) return;

    const db = this.getDb();
    const invites = await fetchGuildInvitesRest(cfg.botToken, cfg.guildId);
    if (!invites) return;

    const snap = await this.getBotSnapshot(false);
    const botUserId = snap.botUserId;
    const knownUses = db.knownInviteUses || {};
    const inviteByCode = new Map(invites.map((i) => [i.code, i]));

    // 1. Check active single-use invites issued to approved users
    const issuedSessions = db.sessions.filter(
      (s) =>
        (s.status === 'link_issued' || s.status === 'entered') &&
        Boolean(s.inviteCode) &&
        !s.inviteDeleted,
    );

    let guildData: Awaited<ReturnType<typeof fetchGuildMembersRest>> = null;
    for (const s of issuedSessions) {
      const code = s.inviteCode!;
      const inv = inviteByCode.get(code);
      const prevUses = knownUses[code] ?? 0;
      const usedNow = !inv || (inv.uses ?? 0) > prevUses;
      if (!usedNow) {
        if (inv) knownUses[code] = inv.uses ?? 0;
        continue;
      }

      if (!guildData) {
        guildData = await fetchGuildMembersRest(cfg.botToken, cfg.guildId);
      }

      if (guildData) {
        const expectedUser = s.discordUserId
          ? guildData.members.find((m) => m.user?.id === s.discordUserId)
          : null;
        if (expectedUser?.user && !s.joinedUserIds.includes(expectedUser.user.id)) {
          s.joinedUserIds.push(expectedUser.user.id);
        } else {
          // Check most recent joiners after the invite was created/updated
          const issuedAtMs = Date.parse(s.updatedAt);
          const recent = guildData.members.filter(
            (m) => m.user && !m.user.bot && m.joined_at && Date.parse(m.joined_at) >= issuedAtMs - 15_000,
          );
          for (const m of recent) {
            if (m.user && !s.joinedUserIds.includes(m.user.id)) {
              s.joinedUserIds.push(m.user.id);
            }
          }
        }
      }

      await invalidateInviteAndCleanupDmRest(cfg.botToken, s);
      delete knownUses[code];

      const isVip = s.tier === 'vip';
      const isWrongAccount =
        Boolean(s.discordUserId) &&
        s.joinedUserIds.some((uid) => uid !== s.discordUserId);
      const isMultiJoin = s.joinedUserIds.length > 1;

      if ((isWrongAccount || isMultiJoin) && !isVip) {
        const toBan = Array.from(
          new Set(
            [...s.joinedUserIds, s.discordUserId].filter((v): v is string => Boolean(v)),
          ),
        );
        const reason = isMultiJoin
          ? 's4Tan Anti-Leak: mais de uma pessoa entrou pelo mesmo link.'
          : 's4Tan Anti-Leak: link único utilizado por outra conta Discord.';
        for (const uid of toBan) {
          await banMemberRest(cfg.botToken, cfg.guildId, uid, reason);
        }
        s.status = 'banned';
        s.banReason = reason;
        s.updatedAt = new Date().toISOString();
        this.saveDb(db);
        this.appendLog(
          'anti_leak_ban',
          `ANTI-LEAK ACIONADO (${s.keyCode}): ${toBan.length} conta(s) banida(s). Motivo: ${reason}`,
          'Sistema Anti-Leak',
          s.id,
        );
        await sendServerLogRest(cfg.botToken, cfg.logChannelId, {
          title: 'Anti-Leak Acionado',
          color: 0x2b2d31,
          description: `Contas banidas por uso compartilhado/indevido do convite \`${code}\` (${s.keyCode}).`,
        });
      } else {
        s.status = 'entered';
        s.updatedAt = new Date().toISOString();
        this.saveDb(db);
        this.appendLog(
          'member_entered',
          `Entrada confirmada com o convite ${code} (${s.discordUsername || s.discordUserId || 'Membro'})${isVip ? ' [VIP]' : ''}. Convite excluído.`,
          'Bot',
          s.id,
        );
        await sendServerLogRest(cfg.botToken, cfg.logChannelId, {
          title: isVip ? 'Membro VIP Entrou no Servidor' : 'Membro Entrou no Servidor',
          color: 0x2b2d31,
          description: `${s.discordUserId ? `<@${s.discordUserId}>` : 'Candidato'} entrou usando o código \`${s.keyCode}\`. O convite \`${code}\` foi excluído.`,
        });
      }
    }

    // 2. Delete invites created by non-admins and warn via DM
    for (const inv of invites) {
      knownUses[inv.code] = inv.uses ?? 0;
      if (!inv.inviter || (botUserId && inv.inviter.id === botUserId) || inv.inviter.bot) {
        continue;
      }
      if (!guildData) {
        guildData = await fetchGuildMembersRest(cfg.botToken, cfg.guildId);
      }
      if (!guildData) continue;
      const member = guildData.members.find((m) => m.user?.id === inv.inviter!.id);
      if (!member) continue;
      const isAdmin = memberHasAdminRole(guildData.guild, {
        userId: inv.inviter.id,
        roles: member.roles || [],
      });
      if (!isAdmin) {
        await discordRest(cfg.botToken, `/invites/${encodeURIComponent(inv.code)}`, {
          method: 'DELETE',
          headers: {
            'X-Audit-Log-Reason': encodeURIComponent(
              's4Tan: apenas administradores podem criar links de convite',
            ),
          },
        });
        delete knownUses[inv.code];
        await sendDmRest(cfg.botToken, inv.inviter.id, {
          content:
            `**Aviso de Segurança — ${guildData.guild.name}**\n\n` +
            `Seu link de convite (\`${inv.code}\`) foi excluído automaticamente porque **apenas Administradores** têm permissão para criar links de convite neste servidor.`,
        });
        this.appendLog(
          'invite_deleted',
          `Convite ${inv.code} criado por não-administrador (${inv.inviter.username || inv.inviter.id}) foi excluído e aviso enviado na DM.`,
          inv.inviter.username || inv.inviter.id,
        );
      }
    }

    db.knownInviteUses = knownUses;
    this.saveDb(db);
  }

  private async handleDiscordInteraction(
    interaction: Record<string, unknown>,
  ): Promise<void> {
    const cfg = this.getEffectiveBotConfig();
    const appId = String(
      interaction.application_id || cfg.clientId || '1578796992849641492',
    );
    const interactionToken = String(interaction.token || '');
    const botToken = cfg.botToken;

    const editOriginal = async (body: Record<string, unknown>) => {
      if (!appId || !interactionToken) return;
      const res = await fetch(
        `https://discord.com/api/v10/webhooks/${appId}/${interactionToken}/messages/@original`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        this.appendLog(
          'bot_status',
          `Falha ao responder interação Discord (HTTP ${res.status}): ${errBody.slice(0, 180)}`,
          'Bot',
        );
      }
    };

    try {
      const type = Number(interaction.type);
      const guildId = String(interaction.guild_id || cfg.guildId || '');
      const channelId = String(interaction.channel_id || '');
      const member = interaction.member as
        | { user?: { id: string; username: string }; permissions?: string }
        | undefined;
      const rawUser = (member?.user || interaction.user) as
        | { id: string; username: string }
        | undefined;
      const userId = rawUser?.id || '';
      const username = rawUser?.username || 'Usuário';
      const isInteractionAdmin = Boolean(
        member?.permissions && (BigInt(member.permissions) & 8n) === 8n,
      );

      // Slash Command (type 2)
      if (type === 2) {
        const data = (interaction.data || {}) as {
          name?: string;
          options?: Array<{ name: string; value: string }>;
        };
        if (data.name === 'gerar-key') {
          const canManage =
            isInteractionAdmin ||
            Boolean(member?.permissions && (BigInt(member.permissions) & 32n) === 32n);
          if (cfg.keyChannelId && channelId !== cfg.keyChannelId && !canManage) {
            await editOriginal({
              content: `Este comando só pode ser usado no canal configurado: <#${cfg.keyChannelId}>.`,
            });
            return;
          }

          const tipoVal = data.options?.find((o) => o.name === 'tipo')?.value;
          const tier: AccessTier = tipoVal === 'vip' ? 'vip' : 'normal';
          const note = data.options?.find((o) => o.name === 'observacao')?.value || '';
          const created = this.createAccessKey({
            source: 'discord_channel',
            tier,
            createdByDiscordId: userId,
            createdByDiscordTag: username,
            note,
          });

          await editOriginal({
            embeds: [
              {
                color: 0x2b2d31,
                title: `Chave ${tier === 'vip' ? 'VIP' : 'Normal'} s4Tan Gerada`,
                description: `Envie esta chave para o candidato colar no site **s4Tan login**:\n\`\`\`\n${created.code}\n\`\`\``,
                fields: [
                  {
                    name: 'Tipo',
                    value:
                      tier === 'vip'
                        ? 'Membro VIP (2 BW corte + 4 plaquinhas)'
                        : 'Membro Normal (1 BW + 4 plaquinhas)',
                  },
                  ...(note ? [{ name: 'Observação', value: note }] : []),
                ],
                timestamp: new Date().toISOString(),
              },
            ],
          });
          await sendServerLogRest(botToken, cfg.logChannelId, {
            title: 'Código Gerado (/gerar-key)',
            color: 0x2b2d31,
            description: `Código \`${created.code}\` (**${tier.toUpperCase()}**) gerado por <@${userId}>.`,
          });
          return;
        }

        if (data.name === 'status-s4tan') {
          const db = this.getDb();
          const pending = db.sessions.filter((s) => s.status === 'pending_review').length;
          const approved = db.sessions.filter((s) =>
            ['approved', 'dm_sent', 'link_issued'].includes(s.status),
          ).length;
          const entered = db.sessions.filter((s) => s.status === 'entered').length;
          const banned = db.sessions.filter((s) => s.status === 'banned').length;
          await editOriginal({
            content: `**s4Tan login — Resumo**\nAguardando revisão: **${pending}**\nAprovados/DM: **${approved}**\nEntraram: **${entered}**\nBanidos (Anti-Leak): **${banned}**`,
          });
          return;
        }
      }

      // Message Component / Button (type 3)
      if (type === 3) {
        const data = (interaction.data || {}) as { custom_id?: string };
        const customId = String(data.custom_id || '');
        const msg = interaction.message as { id?: string } | undefined;

        if (customId === 's4tan_open_ticket') {
          if (!botToken || !guildId) {
            await editOriginal({ content: 'Servidor ou Bot Token não configurado.' });
            return;
          }

          const db = this.getDb();
          const existing = db.ticketChannels.find((t) => t.userId === userId);
          if (existing) {
            const chCheck = await discordRest(botToken, `/channels/${existing.channelId}`);
            if (chCheck.ok) {
              await editOriginal({
                content: `Você já tem um ticket aberto em <#${existing.channelId}>.`,
              });
              return;
            }
            db.ticketChannels = db.ticketChannels.filter((t) => t.userId !== userId);
            this.saveDb(db);
          }

          let botUserId = db.botConfig.botUserId || '';
          if (!botUserId) {
            const snap = await this.getBotSnapshot(false);
            botUserId = snap.botUserId || '';
          }
          const chInfo = await discordRest<{ parent_id?: string | null }>(
            botToken,
            `/channels/${channelId}`,
          );
          const parentId = chInfo.data?.parent_id || undefined;
          const safeName =
            username
              .toLowerCase()
              .replace(/[^a-z0-9]/g, '')
              .slice(0, 14) || userId.slice(-4);

          const overwrites: Array<{ id: string; type: number; allow?: string; deny?: string }> = [
            { id: guildId, type: 0, deny: '1024' }, // @everyone deny VIEW_CHANNEL
            { id: userId, type: 1, allow: '68608' }, // user VIEW_CHANNEL + SEND_MESSAGES + READ_MESSAGE_HISTORY
          ];
          if (botUserId) {
            overwrites.push({ id: botUserId, type: 1, allow: '84992' }); // VIEW + SEND + MANAGE_CHANNELS + EMBED_LINKS
          }

          const createdCh = await discordRest<{ id: string }>(
            botToken,
            `/guilds/${guildId}/channels`,
            {
              method: 'POST',
              body: JSON.stringify({
                name: `ticket-${safeName}`,
                type: 0,
                parent_id: parentId,
                topic: `s4tan_ticket:${userId}`,
                permission_overwrites: overwrites,
              }),
            },
          );

          if (!createdCh.ok || !createdCh.data?.id) {
            await editOriginal({
              content: `Não foi possível abrir seu ticket (${createdCh.errorText || 'erro de permissão'}).`,
            });
            return;
          }

          db.ticketChannels.push({
            channelId: createdCh.data.id,
            userId,
            createdAt: new Date().toISOString(),
          });
          this.saveDb(db);

          const emojis = await ensureGuildCustomEmojisRest(botToken, guildId);
          const selo = fmtEmoji(emojis.selo, '•');
          const vip = fmtEmoji(emojis.vip, '•');
          const caderno = fmtEmoji(emojis.caderno, '•');

          const normalBtn: Record<string, unknown> = {
            type: 2,
            custom_id: `s4tan_ticket_tier:normal:${userId}`,
            label: 'Membro Normal (1 BW)',
            style: 2,
          };
          if (emojis.selo) normalBtn.emoji = { id: emojis.selo.id, name: emojis.selo.name };

          const vipBtn: Record<string, unknown> = {
            type: 2,
            custom_id: `s4tan_ticket_tier:vip:${userId}`,
            label: 'Membro VIP (2 BW Corte)',
            style: 4,
          };
          if (emojis.vip) vipBtn.emoji = { id: emojis.vip.id, name: emojis.vip.name };

          const closeBtn = {
            type: 2,
            custom_id: `s4tan_close_ticket:${userId}`,
            label: 'Fechar Ticket',
            style: 2,
          };

          const panelSendRes = await sendChannelMessageRest(botToken, createdCh.data.id, {
            content: `<@${userId}>`,
            embeds: [
              {
                color: 0x2b2d31,
                title: 'Qual tipo de membro você deseja?',
                description:
                  `${caderno} Olá <@${userId}>! Selecione abaixo uma das duas opções para gerar o seu código de acesso:\n\n` +
                  `${selo} **Membro Normal**\n` +
                  `• Precisa enviar **1 BW + 4 plaquinhas** (\`dog Satan\`, \`zenith s4Tan\`, \`nd s4Tan\`, \`lilith s4Tan\`).\n` +
                  `• Acesso padrão ao servidor.\n\n` +
                  `${vip} **Membro VIP**\n` +
                  `• Precisa enviar **2 BW corte + 4 plaquinhas**.\n` +
                  `• **Benefícios exclusivos:** nunca é banido em nenhuma situação e, se ganhar confiança, tem chance de virar **Subdono, Administrador ou Moderador** com permissões diferentes!`,
                timestamp: new Date().toISOString(),
              },
            ],
            components: [{ type: 1, components: [normalBtn, vipBtn, closeBtn] }],
          });

          if (!panelSendRes.ok) {
            await editOriginal({
              content: `Ticket <#${createdCh.data.id}> criado, mas o bot falhou ao enviar mensagem nele (${panelSendRes.errorText || 'verifique permissões de Enviar Mensagens / Inserir Links'}).`,
            });
            return;
          }

          await editOriginal({
            content: `Ticket criado! Acesse <#${createdCh.data.id}> para escolher seu tipo de membro.`,
          });
          return;
        }

        if (customId.startsWith('s4tan_ticket_tier:')) {
          const parts = customId.split(':');
          const tier: AccessTier = parts[1] === 'vip' ? 'vip' : 'normal';
          const ownerId = parts[2] || '';
          const adminCheck =
            isInteractionAdmin ||
            (guildId ? await isUserGuildAdminRest(botToken, guildId, userId) : false);

          if (ownerId && userId !== ownerId && !adminCheck) {
            await editOriginal({
              content: 'Apenas quem abriu este ticket pode selecionar o tipo de membro.',
            });
            return;
          }

          const created = this.createAccessKey({
            source: 'discord_channel',
            tier,
            createdByDiscordId: userId,
            createdByDiscordTag: username,
            note: `Ticket #${channelId}`,
          });

          if (msg?.id) {
            await discordRest(botToken, `/channels/${channelId}/messages/${msg.id}`, {
              method: 'PATCH',
              body: JSON.stringify({
                components: [
                  {
                    type: 1,
                    components: [
                      {
                        type: 2,
                        custom_id: `s4tan_ticket_done:${created.code}`,
                        label: tier === 'vip' ? 'VIP Selecionado' : 'Normal Selecionado',
                        style: 3,
                        disabled: true,
                      },
                      {
                        type: 2,
                        custom_id: `s4tan_close_ticket:${ownerId || userId}`,
                        label: 'Fechar Ticket',
                        style: 2,
                      },
                    ],
                  },
                ],
              }),
            });
          }

          const siteUrl = cfg.publicSiteUrl || '';
          const tierInfo =
            tier === 'vip'
              ? '**Membro VIP** (envie **2 BW corte** + **4 plaquinhas** no site; acesso imune a banimento e elegível para Subdono/Admin/Moderador)'
              : '**Membro Normal** (envie **1 BW** + **4 plaquinhas** no site)';

          await sendChannelMessageRest(botToken, channelId, {
            content:
              `Seu código de acesso foi gerado como ${tierInfo}.\n\n` +
              `Copie o código da mensagem logo abaixo e cole no site${siteUrl ? ` (${siteUrl})` : ''} — o site já vai identificar automaticamente o seu tipo de membro!`,
          });
          await sendChannelMessageRest(botToken, channelId, {
            content: created.code,
          });

          await sendServerLogRest(botToken, cfg.logChannelId, {
            title: 'Código de Acesso Gerado (Ticket)',
            color: 0x2b2d31,
            description: `<@${userId}> (**${username}**) gerou um código pelo ticket <#${channelId}>.`,
            fields: [
              { name: 'Código', value: `\`${created.code}\``, inline: true },
              {
                name: 'Tipo',
                value: tier === 'vip' ? 'Membro VIP (2 BW Corte)' : 'Membro Normal (1 BW)',
                inline: true,
              },
            ],
          });

          await editOriginal({ content: `Código \`${created.code}\` gerado abaixo!` });
          return;
        }

        if (customId.startsWith('s4tan_close_ticket:')) {
          const ownerId = customId.slice('s4tan_close_ticket:'.length);
          const adminCheck =
            isInteractionAdmin ||
            (guildId ? await isUserGuildAdminRest(botToken, guildId, userId) : false);
          if (ownerId && userId !== ownerId && !adminCheck) {
            await editOriginal({ content: 'Você não tem permissão para fechar este ticket.' });
            return;
          }
          const db = this.getDb();
          db.ticketChannels = db.ticketChannels.filter((t) => t.channelId !== channelId);
          this.saveDb(db);
          await editOriginal({ content: 'Fechando ticket...' });
          await discordRest(botToken, `/channels/${channelId}`, { method: 'DELETE' });
          return;
        }

        if (customId.startsWith('s4tan_claim:')) {
          const sessionId = customId.slice('s4tan_claim:'.length);
          const db = this.getDb();
          const session = db.sessions.find((s) => s.id === sessionId);
          if (!session) {
            await editOriginal({ content: 'Sessão não encontrada ou expirada.' });
            return;
          }
          if (session.discordUserId && userId !== session.discordUserId) {
            await editOriginal({ content: 'Este botão pertence a outra conta do Discord.' });
            return;
          }
          if (session.status === 'banned' || session.status === 'rejected') {
            await editOriginal({
              content: 'Esta sessão foi bloqueada ou rejeitada pela administração.',
            });
            return;
          }
          if (session.status === 'entered') {
            await editOriginal({
              content: 'Você já utilizou este acesso para entrar no servidor.',
            });
            return;
          }
          if (session.status === 'link_issued' && session.inviteUrl && !session.inviteDeleted) {
            await editOriginal({
              content: `Seu convite único já foi gerado:\n${session.inviteUrl}\n\nAviso: Assim que entrar, o link é excluído. Se mais de uma pessoa entrar por ele, todos são banidos.`,
            });
            return;
          }

          if (!cfg.guildId) {
            await editOriginal({
              content: 'Servidor Discord de destino não encontrado na configuração do bot.',
            });
            return;
          }
          const inviteChannelId = await resolveInviteChannelRest(botToken, cfg.guildId);
          if (!inviteChannelId) {
            await editOriginal({
              content: 'Não há canal com permissão para gerar convite no servidor.',
            });
            return;
          }

          const createdInvite = await createSingleUseInviteRest(
            botToken,
            inviteChannelId,
            `s4Tan login: convite único para ${username} (${userId})`,
          );
          if (!createdInvite.ok || !createdInvite.code || !createdInvite.url) {
            await editOriginal({
              content: createdInvite.error || 'Erro ao gerar convite único.',
            });
            return;
          }

          const dmRes = await sendDmRest(botToken, userId, {
            content: `**Seu link de entrada único (expira em 15 min):**\n${createdInvite.url}\n\n**Regra de segurança:** Ao entrar, este convite é apagado e invalidado automaticamente. Se outra conta ou mais de uma pessoa entrar por ele, todos serão banidos.`,
          });

          session.inviteCode = createdInvite.code;
          session.inviteUrl = createdInvite.url;
          session.inviteMessageId = dmRes.messageId;
          session.inviteDeleted = false;
          session.status = 'link_issued';
          session.updatedAt = new Date().toISOString();
          db.knownInviteUses = db.knownInviteUses || {};
          db.knownInviteUses[createdInvite.code] = 0;
          this.saveDb(db);

          this.appendLog(
            'link_claimed',
            `Botão "Pegar Link" acionado por ${username}. Convite único ${createdInvite.code} gerado na hora.`,
            username,
            session.id,
          );

          if (msg?.id && channelId) {
            await discordRest(botToken, `/channels/${channelId}/messages/${msg.id}`, {
              method: 'PATCH',
              body: JSON.stringify({
                components: [
                  {
                    type: 1,
                    components: [
                      {
                        type: 2,
                        custom_id: `s4tan_claimed:${session.id}`,
                        label: 'Link Gerado',
                        style: 2,
                        disabled: true,
                      },
                    ],
                  },
                ],
              }),
            });
          }

          await editOriginal({
            content: dmRes.sent
              ? 'Convite único gerado e enviado na sua DM!'
              : `Convite único gerado:\n${createdInvite.url}`,
          });
          return;
        }

        if (
          customId.startsWith('s4tan_admin_approve:') ||
          customId.startsWith('s4tan_admin_reject:')
        ) {
          const isApprove = customId.startsWith('s4tan_admin_approve:');
          const sessionId = customId.slice(
            isApprove ? 's4tan_admin_approve:'.length : 's4tan_admin_reject:'.length,
          );

          if (!cfg.guildId) {
            await editOriginal({
              content: 'Servidor principal ainda não configurado no painel administrativo.',
            });
            return;
          }

          const hasAdmin = await isUserGuildAdminRest(botToken, cfg.guildId, userId);
          if (!hasAdmin) {
            await editOriginal({
              content: 'Você não possui permissão de Administrador no servidor configurado.',
            });
            return;
          }

          const db = this.getDb();
          const session = db.sessions.find((s) => s.id === sessionId);
          if (!session) {
            await editOriginal({ content: 'Sessão não encontrada.' });
            return;
          }
          if (session.status !== 'pending_review' && session.status !== 'awaiting_discord') {
            if (msg?.id && channelId) {
              await discordRest(botToken, `/channels/${channelId}/messages/${msg.id}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  components: [
                    {
                      type: 1,
                      components: [
                        {
                          type: 2,
                          custom_id: `s4tan_admin_done:${session.id}`,
                          label: `Já analisado (${session.status})`,
                          style: 2,
                          disabled: true,
                        },
                      ],
                    },
                  ],
                }),
              });
            }
            await editOriginal({
              content: `Esta solicitação já foi decidida (status atual: ${session.status}).`,
            });
            return;
          }

          if (isApprove) {
            if (!session.discordUserId) {
              await editOriginal({ content: 'O candidato ainda não conectou o Discord.' });
              return;
            }
            session.status = 'approved';
            session.rejectReason = null;
            session.updatedAt = new Date().toISOString();
            this.saveDb(db);
            this.appendLog(
              'approved',
              `Sessão ${session.keyCode} (${session.discordUsername || session.discordUserId}) aprovada via DM por ${username}.`,
              username,
              session.id,
            );
            if (msg?.id && channelId) {
              await discordRest(botToken, `/channels/${channelId}/messages/${msg.id}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  components: [
                    {
                      type: 1,
                      components: [
                        {
                          type: 2,
                          custom_id: `s4tan_admin_done:${session.id}`,
                          label: `Aprovado por ${username}`,
                          style: 3,
                          disabled: true,
                        },
                      ],
                    },
                  ],
                }),
              });
            }
            const dmResult = await this.sendApprovalDm(session.id);
            await sendServerLogRest(botToken, cfg.logChannelId, {
              title: 'Código Aceito e Aprovado',
              color: 0x2b2d31,
              description: `A solicitação do código \`${session.keyCode}\` foi **aceita** por <@${userId}> (**${username}**).`,
              fields: [
                {
                  name: 'Candidato',
                  value: `${session.discordUsername || session.discordUserId} (<@${session.discordUserId}>)`,
                  inline: true,
                },
                {
                  name: 'Tipo',
                  value: session.tier === 'vip' ? 'Membro VIP' : 'Membro Normal',
                  inline: true,
                },
              ],
            });
            await editOriginal({
              content: dmResult.sent
                ? `Aprovado! DM com botão "Pegar Link" enviada para ${session.discordUsername || session.discordUserId}.`
                : `Aprovado, mas não foi possível enviar DM ao candidato: ${dmResult.error}`,
            });
          } else {
            session.status = 'rejected';
            session.rejectReason = `Recusado via Discord por ${username}`;
            session.updatedAt = new Date().toISOString();
            this.saveDb(db);
            this.appendLog(
              'rejected',
              `Sessão ${session.keyCode} recusada via DM por ${username}.`,
              username,
              session.id,
            );
            if (msg?.id && channelId) {
              await discordRest(botToken, `/channels/${channelId}/messages/${msg.id}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  components: [
                    {
                      type: 1,
                      components: [
                        {
                          type: 2,
                          custom_id: `s4tan_admin_done:${session.id}`,
                          label: `Rejeitado por ${username}`,
                          style: 4,
                          disabled: true,
                        },
                      ],
                    },
                  ],
                }),
              });
            }
            await sendServerLogRest(botToken, cfg.logChannelId, {
              title: 'Solicitação Rejeitada',
              color: 0x2b2d31,
              description: `O pedido do código \`${session.keyCode}\` foi rejeitado por <@${userId}> (**${username}**).`,
            });
            await editOriginal({ content: `Solicitação ${session.keyCode} rejeitada.` });
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro interno na interação.';
      this.appendLog('bot_status', `Erro em interação Discord: ${msg}`, 'Bot');
      await editOriginal({ content: 'Erro ao processar solicitação.' }).catch(() => null);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const reqUrl = new URL(request.url);
    const pathname = reqUrl.pathname;
    const method = request.method.toUpperCase();
    const reqOrigin = request.headers.get('origin') || undefined;

    const corsHeaders: Record<string, string> = {};
    if (reqOrigin && isAllowedPublicOrigin(reqOrigin, reqUrl)) {
      corsHeaders['Access-Control-Allow-Origin'] = reqOrigin;
      corsHeaders.Vary = 'Origin';
      corsHeaders['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      corsHeaders['Access-Control-Allow-Headers'] =
        'Content-Type, Authorization, x-session-token';
    }

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...corsHeaders,
        },
      });

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // Internal Cron endpoint
    if (pathname === '/api/internal/cron' && method === 'POST') {
      await this.auditGuildInvitesAndJoins();
      return json({ ok: true });
    }

    // Discord HTTP Interactions Endpoint
    if (
      (pathname === '/api/discord/interactions' ||
        pathname === '/api/discord/interactions/' ||
        pathname === '/interactions' ||
        pathname === '/interactions/') &&
      method === 'POST'
    ) {
      const signatureHex = request.headers.get('x-signature-ed25519') || '';
      const timestamp = request.headers.get('x-signature-timestamp') || '';
      const rawBody = await request.text();
      if (!signatureHex || !timestamp) {
        return json({ error: 'Missing Discord signature headers' }, 401);
      }

      let publicKey = this.getEffectiveBotConfig().publicKey || '';
      if (!publicKey) {
        const snap = await this.getBotSnapshot(false);
        publicKey = snap.verifyKey || '';
      }
      if (!publicKey) {
        return json({ error: 'Discord Public Key não configurada.' }, 401);
      }

      const valid = await verifyDiscordEd25519(publicKey, signatureHex, timestamp, rawBody);
      if (!valid) {
        return json({ error: 'Invalid Discord request signature' }, 401);
      }

      const interaction = JSON.parse(rawBody) as Record<string, unknown>;
      if (Number(interaction.type) === 1) {
        return json({ type: 1 });
      }

      // Defer ephemerally (flags: 64) and run async work in waitUntil to avoid 3s Discord timeout
      this.ctx.waitUntil(this.handleDiscordInteraction(interaction));
      return json({
        type: 5,
        data: { flags: 64 },
      });
    }

    // Health check
    if (pathname === '/api/health' && method === 'GET') {
      const cfg = this.getEffectiveBotConfig();
      const bot = await this.getBotSnapshot(false);
      return json({
        ok: true,
        runtime: 'cloudflare',
        appName: 's4Tan login',
        botStatus: bot.status,
        botTag: bot.botTag,
        guildName: bot.guildName,
        oauthConfigured: Boolean(cfg.clientId && cfg.clientSecret),
      });
    }

    // Discord OAuth2 URL generator
    if (pathname === '/api/auth/discord/url' && method === 'GET') {
      const cfg = this.getEffectiveBotConfig();
      if (!cfg.clientId || !cfg.clientSecret) {
        return json(
          {
            error:
              'Discord OAuth2 não configurado. O administrador precisa definir Client ID e Client Secret no painel ADM ou nas variáveis do Cloudflare Worker.',
          },
          400,
        );
      }

      const purpose = reqUrl.searchParams.get('purpose') === 'session' ? 'session' : 'self_key';
      const sessionId = reqUrl.searchParams.get('sessionId');
      const requestedOrigin = reqUrl.searchParams.get('origin') || undefined;

      if (purpose === 'session') {
        if (!sessionId) return json({ error: 'ID da sessão ausente.' }, 400);
        const db = this.getDb();
        const session = db.sessions.find((s) => s.id === sessionId);
        if (!session) return json({ error: 'Sessão não encontrada.' }, 404);
        const sessionToken = request.headers.get('x-session-token');
        if (!sessionToken || sessionToken !== session.clientToken) {
          return json({ error: 'Token de sessão inválido.' }, 401);
        }
      }

      const redirectUri = getAllowedCallbackUrl(requestedOrigin, request);
      const returnOrigin =
        requestedOrigin && isAllowedPublicOrigin(requestedOrigin, reqUrl)
          ? new URL(requestedOrigin).origin
          : new URL(redirectUri).origin;

      const state = await signPayload(
        {
          kind: 'oauth_state',
          purpose,
          sessionId,
          redirectUri,
          returnOrigin,
          nonce: randomHex(12),
        } satisfies Omit<OAuthStatePayload, 'exp'>,
        this.getSigningSecret(),
        600,
      );

      const params = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'identify',
        state,
        prompt: 'consent',
      });

      return json({
        url: `https://discord.com/oauth2/authorize?${params.toString()}`,
        callbackUrl: redirectUri,
      });
    }

    // Discord OAuth2 callback
    if ((pathname === '/auth/callback' || pathname === '/auth/callback/') && method === 'GET') {
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

      const fallbackOrigin = getAllowedCallbackUrl(undefined, request).replace(
        /\/auth\/callback$/,
        '',
      );
      const redirectWithError = (message: string, targetOrigin?: string) => {
        const base =
          targetOrigin && isAllowedPublicOrigin(targetOrigin, reqUrl)
            ? targetOrigin
            : fallbackOrigin;
        const redirectUrl = `${base}/?dc_error=${encodeURIComponent(message)}`;
        const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Aviso de Autenticação — s4Tan</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    body { margin: 0; background: #09090b; color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 1.5rem; box-sizing: border-box; }
    .card { background: #111114; border: 1px solid #7f1d1d; border-radius: 1rem; max-width: 440px; width: 100%; padding: 2rem; text-align: center; }
    h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 0.5rem; color: #f87171; }
    p { font-size: 0.875rem; color: #d4d4d8; line-height: 1.5; margin: 0 0 1.25rem; }
    .btn { display: inline-flex; align-items: center; justify-content: center; width: 100%; padding: 0.75rem 1.25rem; background: #dc2626; color: #fff; border: none; border-radius: 0.5rem; font-size: 0.875rem; font-weight: 500; cursor: pointer; text-decoration: none; box-sizing: border-box; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Aviso do Discord</h1>
    <p>${escapeHtml(message)}</p>
    <a href="${escapeHtml(redirectUrl)}" class="btn">Voltar para a Tela Principal</a>
  </div>
</body>
</html>`;
        return new Response(html, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      };

      const code = reqUrl.searchParams.get('code') || '';
      const stateRaw = reqUrl.searchParams.get('state') || '';
      const oauthError = reqUrl.searchParams.get('error') || '';
      const state = await verifySignedPayload<OAuthStatePayload>(stateRaw, this.getSigningSecret());
      const targetOrigin =
        state?.returnOrigin ||
        (state?.redirectUri ? new URL(state.redirectUri).origin : fallbackOrigin);

      if (oauthError) {
        return redirectWithError('Autorização cancelada no Discord. Tente novamente.', targetOrigin);
      }
      if (!code || !state || state.kind !== 'oauth_state') {
        return redirectWithError(
          'Sessão de login expirada. Tente conectar o Discord novamente.',
          targetOrigin,
        );
      }

      const cfg = this.getEffectiveBotConfig();
      if (!cfg.clientId || !cfg.clientSecret) {
        return redirectWithError(
          'Client ID ou Client Secret não configurados no servidor.',
          targetOrigin,
        );
      }

      try {
        const tokenBody = new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: state.redirectUri,
        });

        const tokenResp = await fetch('https://discord.com/api/v10/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: tokenBody.toString(),
        });

        if (!tokenResp.ok) {
          return redirectWithError(
            'Erro ao validar login com o Discord. Verifique se o Redirect URI está cadastrado no Discord Developer Portal.',
            targetOrigin,
          );
        }

        const tokenData = (await tokenResp.json()) as { access_token?: string };
        if (!tokenData.access_token) {
          return redirectWithError('Resposta inválida do Discord.', targetOrigin);
        }

        const userResp = await fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        if (!userResp.ok) {
          return redirectWithError(
            'Não foi possível carregar seu perfil do Discord.',
            targetOrigin,
          );
        }

        const discordUser = (await userResp.json()) as {
          id: string;
          username: string;
          global_name?: string | null;
          avatar?: string | null;
        };

        const displayUsername = discordUser.global_name
          ? `${discordUser.global_name} (@${discordUser.username})`
          : discordUser.username;

        const avatarUrl = discordUser.avatar
          ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png?size=128`
          : null;

        const discordToken = await signPayload(
          {
            kind: 'discord_oauth',
            discordUserId: discordUser.id,
            discordUsername: displayUsername,
            discordAvatar: avatarUrl,
          } satisfies Omit<DiscordProofTokenPayload, 'exp'>,
          this.getSigningSecret(),
          3600,
        );

        let restoredClientToken: string | null = null;
        if (state.purpose === 'session' && state.sessionId) {
          const db = this.getDb();
          const session = db.sessions.find((s) => s.id === state.sessionId);
          if (session && session.status !== 'banned' && session.status !== 'rejected') {
            restoredClientToken = session.clientToken;
            session.discordUserId = discordUser.id;
            session.discordUsername = displayUsername;
            session.discordAvatar = avatarUrl;
            let becamePending = false;
            const uploadedCount = Object.keys(session.proofs).length;
            const requiredCount = getProofSlotsForTier(session.tier).length;
            if (uploadedCount === requiredCount && session.status === 'awaiting_discord') {
              session.status = 'pending_review';
              becamePending = true;
            }
            session.updatedAt = new Date().toISOString();
            this.saveDb(db);
            this.appendLog(
              'discord_connected',
              `Conta Discord ${displayUsername} (${discordUser.id}) conectada à sessão ${session.keyCode}.`,
              displayUsername,
              session.id,
            );
            if (becamePending) {
              await this.notifyAdminsNewPendingSession(session.id);
            }
          }
        }

        const db = this.getDb();
        const nowMs = Date.now();
        db.pendingDiscordCodes = db.pendingDiscordCodes.filter((c) => c.expiresAt > nowMs);
        let autoCode = `DC-${randomHex(6).toUpperCase()}`;
        while (db.pendingDiscordCodes.some((c) => c.code === autoCode)) {
          autoCode = `DC-${randomHex(6).toUpperCase()}`;
        }
        db.pendingDiscordCodes.push({
          code: autoCode,
          discordUserId: discordUser.id,
          discordUsername: displayUsername,
          discordAvatar: avatarUrl,
          discordToken,
          purpose: state.purpose,
          sessionId: state.sessionId,
          sessionClientToken: restoredClientToken,
          expiresAt: nowMs + 10 * 60 * 1000,
        });
        this.saveDb(db);
        const redirectTarget = `${targetOrigin}/?dc_auto=${encodeURIComponent(autoCode)}&dc_mode=${encodeURIComponent(state.purpose)}`;
        const successHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Discord Conectado — s4Tan</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    body { margin: 0; background: #09090b; color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 1.5rem; box-sizing: border-box; }
    .card { background: #111114; border: 1px solid #27272a; border-radius: 1rem; max-width: 420px; width: 100%; padding: 2rem; text-align: center; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.6); }
    .avatar { width: 56px; height: 56px; border-radius: 50%; margin: 0 auto 1rem; border: 2px solid #ef4444; }
    h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 0.5rem; color: #fff; }
    p { font-size: 0.875rem; color: #a1a1aa; line-height: 1.5; margin: 0 0 1.25rem; }
    .code-box { background: #000; border: 1px dashed #ef4444; border-radius: 0.5rem; padding: 0.875rem 1rem; font-family: ui-monospace, monospace; font-size: 1.5rem; font-weight: 700; color: #34d399; letter-spacing: 0.08em; margin-bottom: 1.25rem; user-select: all; }
    .btn { display: inline-flex; align-items: center; justify-content: center; width: 100%; padding: 0.75rem 1.25rem; background: #dc2626; color: #fff; border: none; border-radius: 0.5rem; font-size: 0.875rem; font-weight: 500; cursor: pointer; text-decoration: none; box-sizing: border-box; transition: background 0.15s; }
    .btn:hover { background: #b91c1c; }
    .sub { margin-top: 1rem; font-size: 0.75rem; color: #71717a; }
  </style>
</head>
<body>
  <div class="card">
    ${avatarUrl ? `<img class="avatar" src="${escapeHtml(avatarUrl)}" alt="Avatar" />` : ''}
    <h1>Discord Autorizado!</h1>
    <p>Olá, <strong style="color:#f4f4f5">${escapeHtml(displayUsername)}</strong>.<br />Volte para a tela do site e cole o código abaixo:</p>
    <div class="code-box" id="authCode">${autoCode}</div>
    <button type="button" class="btn" id="btnAction" onclick="handleReturn()">Copiar Código e Voltar</button>
    <div class="sub">Se você abriu em outra aba, esta janela tentará se fechar automaticamente.</div>
  </div>
  <script>
    const code = ${JSON.stringify(autoCode)};
    const redirectTarget = ${JSON.stringify(redirectTarget)};
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: 'DISCORD_AUTH_CODE', code: code }, '*');
      }
      localStorage.setItem('s4tan_latest_auth_code', code);
    } catch(e) {}
    function handleReturn() {
      try {
        navigator.clipboard.writeText(code);
      } catch(e) {}
      if (window.opener && !window.opener.closed) {
        try {
          window.opener.focus();
        } catch(e) {}
        window.close();
      } else {
        window.location.href = redirectTarget;
      }
    }
  </script>
</body>
</html>`;

        return new Response(successHtml, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      } catch {
        return redirectWithError(
          'Erro inesperado ao conectar ao Discord. Tente novamente.',
          targetOrigin,
        );
      }
    }

    // Redeem one-time Discord activation code
    if (pathname === '/api/auth/discord/redeem-code' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        code?: string;
        sessionId?: string;
        sessionToken?: string;
      };
      const clean = (body.code || '').trim().toUpperCase();
      const db = this.getDb();
      const nowMs = Date.now();
      db.pendingDiscordCodes = db.pendingDiscordCodes.filter((c) => c.expiresAt > nowMs);
      const idx = db.pendingDiscordCodes.findIndex((c) => c.code === clean);
      if (!clean || idx === -1) {
        const keyTarget = db.keys.find((k) => k.code === clean);
        if (keyTarget && keyTarget.status === 'active') {
          this.saveDb(db);
          return json(
            {
              error:
                `A chave ${clean} é uma Chave de Acesso da sessão. Use a opção "Colocar Chave" ou "Entrar com Chave" para começar.`,
              isAccessKey: true,
              keyCode: keyTarget.code,
            },
            400,
          );
        }
        this.saveDb(db);
        return json({ error: 'Código inválido ou expirado. Faça login no Discord para obter o código de ativação.' }, 404);
      }
      const [redeemed] = db.pendingDiscordCodes.splice(idx, 1);
      this.saveDb(db);

      let updatedSession: ReturnType<typeof sanitizeSessionForCandidate> | null = null;
      const sessionId = body.sessionId || redeemed.sessionId || null;
      const sessionToken = body.sessionToken || redeemed.sessionClientToken || null;

      if (sessionId && sessionToken) {
        const db2 = this.getDb();
        const session = db2.sessions.find((s) => s.id === sessionId);
        if (
          session &&
          session.clientToken === sessionToken &&
          session.status !== 'banned' &&
          session.status !== 'rejected'
        ) {
          session.discordUserId = redeemed.discordUserId;
          session.discordUsername = redeemed.discordUsername;
          session.discordAvatar = redeemed.discordAvatar;
          let becamePending = false;
          const requiredCount = getProofSlotsForTier(session.tier).length;
          if (
            Object.keys(session.proofs).length === requiredCount &&
            (session.status === 'awaiting_upload' || session.status === 'awaiting_discord')
          ) {
            session.status = 'pending_review';
            becamePending = true;
          }
          session.updatedAt = new Date().toISOString();
          this.saveDb(db2);
          this.appendLog(
            'discord_connected',
            `Conta Discord ${redeemed.discordUsername} ativada na sessão ${session.keyCode}.`,
            redeemed.discordUsername,
            session.id,
          );
          if (becamePending) {
            await this.notifyAdminsNewPendingSession(session.id);
          }
          updatedSession = sanitizeSessionForCandidate(session);
        }
      }

      return json({
        ok: true,
        purpose: redeemed.purpose || 'self_key',
        discordToken: redeemed.discordToken,
        clientToken: sessionToken,
        user: {
          id: redeemed.discordUserId,
          username: redeemed.discordUsername,
          avatar: redeemed.discordAvatar,
        },
        session: updatedSession,
      });
    }

    // Self-service key generation
    if (pathname === '/api/keys/self-generate' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { discordToken?: string };
      const verified = await verifySignedPayload<DiscordProofTokenPayload>(
        body.discordToken || '',
        this.getSigningSecret(),
      );
      if (!verified || verified.kind !== 'discord_oauth') {
        return json(
          { error: 'Você precisa conectar sua conta Discord ao bot antes de gerar uma chave.' },
          401,
        );
      }

      const db = this.getDb();
      const existingActive = db.keys.find(
        (k) =>
          k.source === 'website_self' &&
          k.createdByDiscordId === verified.discordUserId &&
          k.status === 'active',
      );
      if (existingActive) {
        return json({
          key: existingActive.code,
          tier: existingActive.tier,
          reused: true,
          user: {
            id: verified.discordUserId,
            username: verified.discordUsername,
            avatar: verified.discordAvatar,
          },
        });
      }

      const created = this.createAccessKey({
        source: 'website_self',
        tier: 'normal',
        createdByDiscordId: verified.discordUserId,
        createdByDiscordTag: verified.discordUsername,
        note: 'Gerada pelo site após conexão Discord',
      });

      const cfg = this.getEffectiveBotConfig();
      await sendServerLogRest(cfg.botToken, cfg.logChannelId, {
        title: 'Código Gerado pelo Site',
        color: 0x2b2d31,
        description: `Código \`${created.code}\` (**NORMAL**) gerado pelo site por <@${verified.discordUserId}> (**${verified.discordUsername}**).`,
      });

      return json({
        key: created.code,
        tier: created.tier,
        reused: false,
        user: {
          id: verified.discordUserId,
          username: verified.discordUsername,
          avatar: verified.discordAvatar,
        },
      });
    }

    // Open session with access key
    if (pathname === '/api/sessions/open' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        keyCode?: string;
        clientToken?: string;
      };
      const rawKey = (body.keyCode || '').trim().toUpperCase();
      if (!rawKey) return json({ error: 'Informe uma chave de acesso válida.' }, 400);

      const db = this.getDb();
      const keyRecord = db.keys.find((k) => k.code.toUpperCase() === rawKey);
      if (!keyRecord) return json({ error: 'Chave de acesso não encontrada.' }, 404);
      if (keyRecord.status === 'revoked') {
        return json({ error: 'Esta chave de acesso foi revogada.' }, 403);
      }

      if (keyRecord.status === 'used' && keyRecord.sessionId) {
        const existingSession = db.sessions.find((s) => s.id === keyRecord.sessionId);
        if (existingSession) {
          if (body.clientToken && body.clientToken === existingSession.clientToken) {
            return json({
              session: sanitizeSessionForCandidate(existingSession),
              clientToken: existingSession.clientToken,
            });
          }
          if (existingSession.status === 'awaiting_upload') {
            return json({
              session: sanitizeSessionForCandidate(existingSession),
              clientToken: existingSession.clientToken,
            });
          }
          return json(
            {
              error:
                'Esta chave já abriu uma sessão em andamento. Use "Verificar Status" com o ID da sua sessão ou solicite uma nova chave.',
            },
            409,
          );
        }
      }

      const now = new Date().toISOString();
      const session: VerificationSession = {
        id: randomUuid(),
        clientToken: randomHex(24),
        keyCode: keyRecord.code,
        tier: keyRecord.tier === 'vip' ? 'vip' : 'normal',
        status: 'awaiting_upload',
        proofs: {},
        discordUserId: null,
        discordUsername: null,
        discordAvatar: null,
        dmMessageId: null,
        inviteMessageId: null,
        dmError: null,
        inviteCode: null,
        inviteUrl: null,
        inviteDeleted: false,
        joinedUserIds: [],
        rejectReason: null,
        banReason: null,
        createdAt: now,
        updatedAt: now,
      };

      keyRecord.status = 'used';
      keyRecord.sessionId = session.id;
      db.sessions.unshift(session);
      this.saveDb(db);

      this.appendLog(
        'session_opened',
        `Sessão aberta com a chave ${keyRecord.code} (${session.tier.toUpperCase()}).`,
        keyRecord.createdByDiscordTag || 'Candidato',
        session.id,
      );

      return json({
        session: sanitizeSessionForCandidate(session),
        clientToken: session.clientToken,
      });
    }

    // Status lookup
    if (pathname === '/api/sessions/status-lookup' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { query?: string };
      const query = (body.query || '').trim();
      if (!query) return json({ error: 'Informe a chave de acesso ou o ID da sessão.' }, 400);

      await this.auditGuildInvitesAndJoins().catch(() => null);
      const db = this.getDb();
      const upper = query.toUpperCase();
      const session = db.sessions.find(
        (s) => s.keyCode.toUpperCase() === upper || s.id === query,
      );
      if (!session) {
        return json({ error: 'Nenhuma sessão encontrada para esta chave ou ID.' }, 404);
      }

      return json({
        session: {
          id: session.id,
          keyCode: session.keyCode,
          tier: session.tier,
          status: session.status,
          proofCount: Object.keys(session.proofs).length,
          requiredProofs: getProofSlotsForTier(session.tier).length,
          discordConnected: Boolean(session.discordUserId),
          discordUsername: session.discordUsername,
          dmError: session.dmError,
          inviteDeleted: session.inviteDeleted,
          rejectReason: session.rejectReason,
          banReason: session.banReason,
          updatedAt: session.updatedAt,
        },
      });
    }

    // Session details / upload / connect-discord
    const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)(?:\/(upload|connect-discord))?$/);
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const action = sessionMatch[2] || '';

      if (!action && method === 'GET') {
        const dbPre = this.getDb();
        const foundPre = dbPre.sessions.find((s) => s.id === sessionId);
        if (!foundPre) return json({ error: 'Sessão não encontrada.' }, 404);
        const sessionToken = request.headers.get('x-session-token');
        const isAdmin = await this.isAdminRequest(request);
        if (!isAdmin && (!sessionToken || sessionToken !== foundPre.clientToken)) {
          return json({ error: 'Acesso negado à sessão.' }, 401);
        }
        if (foundPre.status === 'link_issued') {
          await this.auditGuildInvitesAndJoins().catch(() => null);
        }
        const fresh = this.getDb().sessions.find((s) => s.id === sessionId) || foundPre;
        return json({ session: sanitizeSessionForCandidate(fresh) });
      }

      if (action === 'upload' && method === 'POST') {
        const db = this.getDb();
        const session = db.sessions.find((s) => s.id === sessionId);
        if (!session) return json({ error: 'Sessão não encontrada.' }, 404);
        const sessionToken = request.headers.get('x-session-token');
        if (!sessionToken || sessionToken !== session.clientToken) {
          return json({ error: 'Token da sessão inválido.' }, 401);
        }
        if (session.status === 'banned' || session.status === 'rejected') {
          return json({ error: 'Esta sessão não aceita novos envios.' }, 403);
        }

        let formData: FormData;
        try {
          formData = await request.formData();
        } catch {
          return json({ error: 'Erro ao processar arquivos enviados.' }, 400);
        }

        const expectedSlots = getProofSlotsForTier(session.tier);
        const now = new Date().toISOString();

        for (const slotMeta of expectedSlots) {
          const entry = formData.get(slotMeta.slot);
          if (!entry || typeof entry === 'string') continue;
          const file = entry as File;
          const ext = ALLOWED_MIMES[file.type];
          if (!ext) {
            return json({ error: 'Formato inválido. Envie apenas PNG, JPG ou WEBP.' }, 400);
          }
          if (file.size > MAX_UPLOAD_BYTES) {
            return json({ error: 'Cada imagem deve ter no máximo 10 MB.' }, 400);
          }

          const old = session.proofs[slotMeta.slot];
          if (old) {
            this.deleteProofFile(old.filename);
          }

          const filename = `${randomUuid()}.${ext}`;
          const bytes = new Uint8Array(await file.arrayBuffer());
          this.storeProofBytes(filename, file.type, bytes);

          session.proofs[slotMeta.slot] = {
            slot: slotMeta.slot,
            label: slotMeta.title,
            filename,
            mimeType: file.type,
            size: file.size,
            uploadedAt: now,
          };
        }

        const uploadedCount = expectedSlots.filter((s) => Boolean(session.proofs[s.slot])).length;
        if (uploadedCount < expectedSlots.length) {
          this.saveDb(db);
          const desc = session.tier === 'vip' ? '2 BW corte + 4 plaquinhas' : '1 BW + 4 plaquinhas';
          return json(
            {
              error: `Envie todas as ${expectedSlots.length} imagens obrigatórias (${desc}). Recebidas: ${uploadedCount}/${expectedSlots.length}.`,
              session: sanitizeSessionForCandidate(session),
            },
            400,
          );
        }

        session.status = session.discordUserId ? 'pending_review' : 'awaiting_discord';
        session.updatedAt = now;
        this.saveDb(db);

        const desc = session.tier === 'vip' ? '2 BW corte + 4 plaquinhas' : '1 BW + 4 plaquinhas';
        this.appendLog(
          'proofs_uploaded',
          `${expectedSlots.length} imagens (${desc}) enviadas na sessão ${session.keyCode}.`,
          session.discordUsername || 'Candidato',
          session.id,
        );

        if (session.status === 'pending_review') {
          await this.notifyAdminsNewPendingSession(session.id);
        }

        return json({ session: sanitizeSessionForCandidate(session) });
      }

      if (action === 'connect-discord' && method === 'POST') {
        const db = this.getDb();
        const session = db.sessions.find((s) => s.id === sessionId);
        if (!session) return json({ error: 'Sessão não encontrada.' }, 404);
        const sessionToken = request.headers.get('x-session-token');
        if (!sessionToken || sessionToken !== session.clientToken) {
          return json({ error: 'Token da sessão inválido.' }, 401);
        }
        if (session.status === 'banned' || session.status === 'rejected') {
          return json({ error: 'Sessão bloqueada.' }, 403);
        }

        const body = (await request.json().catch(() => ({}))) as { discordToken?: string };
        const verified = await verifySignedPayload<DiscordProofTokenPayload>(
          body.discordToken || '',
          this.getSigningSecret(),
        );
        if (!verified || verified.kind !== 'discord_oauth') {
          return json({ error: 'Conexão OAuth do Discord inválida ou expirada.' }, 401);
        }

        session.discordUserId = verified.discordUserId;
        session.discordUsername = verified.discordUsername;
        session.discordAvatar = verified.discordAvatar;

        let becamePending = false;
        const requiredCount = getProofSlotsForTier(session.tier).length;
        if (Object.keys(session.proofs).length === requiredCount) {
          if (session.status === 'awaiting_upload' || session.status === 'awaiting_discord') {
            session.status = 'pending_review';
            becamePending = true;
          }
        } else {
          session.status = 'awaiting_upload';
        }
        session.updatedAt = new Date().toISOString();
        this.saveDb(db);

        this.appendLog(
          'discord_connected',
          `Conta Discord ${verified.discordUsername} vinculada à sessão ${session.keyCode}.`,
          verified.discordUsername,
          session.id,
        );

        if (becamePending) {
          await this.notifyAdminsNewPendingSession(session.id);
        }

        return json({ session: sanitizeSessionForCandidate(session) });
      }
    }

    // Protected proof image retrieval
    const proofMatch = pathname.match(/^\/api\/proofs\/([^/]+)$/);
    if (proofMatch && method === 'GET') {
      const filename = decodeURIComponent(proofMatch[1]);
      if (!/^[a-f0-9-]+\.(jpg|jpeg|png|webp)$/.test(filename)) {
        return json({ error: 'Nome de arquivo inválido.' }, 400);
      }

      const isAdmin = await this.isAdminRequest(request);
      if (!isAdmin) {
        const sessionToken = request.headers.get('x-session-token');
        if (!sessionToken) return json({ error: 'Autorização necessária.' }, 401);
        const db = this.getDb();
        const ownsFile = db.sessions.some(
          (s) =>
            s.clientToken === sessionToken &&
            Object.values(s.proofs).some((p) => p?.filename === filename),
        );
        if (!ownsFile) return json({ error: 'Acesso negado a esta imagem.' }, 403);
      }

      const fileData = this.readProofFile(filename);
      if (!fileData) return json({ error: 'Imagem não encontrada.' }, 404);

      const copy = new Uint8Array(fileData.bytes.byteLength);
      copy.set(fileData.bytes);
      return new Response(copy.buffer, {
        status: 200,
        headers: {
          'Content-Type': fileData.mimeType,
          'Cache-Control': 'private, max-age=300',
          ...corsHeaders,
        },
      });
    }

    // Admin Auth Status / Claim / Login
    if (pathname === '/api/admin/status' && method === 'GET') {
      const envPasskey = (this.env.ADMIN_PASSKEY || '').trim();
      const authenticated = await this.isAdminRequest(request);
      return json({
        passkeyConfigured: true,
        envManaged: Boolean(envPasskey),
        authenticated,
      });
    }

    if (pathname === '/api/admin/claim' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { passkey?: string };
      const passkey = (body.passkey || '').trim();
      if (passkey.length < 6) {
        return json({ error: 'A chave admin deve ter pelo menos 6 caracteres.' }, 400);
      }

      const db = this.getDb();
      db.adminPasskeyHash = await hashPasskey(passkey);
      this.saveDb(db);

      const token = await signPayload(
        { kind: 'admin', iat: Math.floor(Date.now() / 1000) } satisfies Omit<
          AdminTokenPayload,
          'exp'
        >,
        this.getSigningSecret(),
        43200,
      );
      this.appendLog('bot_status', 'Chave administrativa atualizada pelo Admin.', 'Admin');
      return json({ token });
    }

    if (pathname === '/api/admin/login' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { passkey?: string };
      const passkey = (body.passkey || '').trim();
      if (!passkey) return json({ error: 'Digite a chave administrativa.' }, 400);

      const envPasskey = (this.env.ADMIN_PASSKEY || '').trim();
      const db = this.getDb();
      let valid = false;

      if (passkey === DEFAULT_ADMIN_PASSKEY) {
        valid = true;
      } else if (envPasskey && (await verifyConstantTimeText(passkey, envPasskey))) {
        valid = true;
      } else if (db.adminPasskeyHash && (await verifyPasskeyHash(passkey, db.adminPasskeyHash))) {
        valid = true;
      }

      if (!valid) return json({ error: 'Chave administrativa incorreta.' }, 401);

      const token = await signPayload(
        { kind: 'admin', iat: Math.floor(Date.now() / 1000) } satisfies Omit<
          AdminTokenPayload,
          'exp'
        >,
        this.getSigningSecret(),
        43200,
      );
      return json({ token });
    }

    // Protected Admin APIs
    if (pathname.startsWith('/api/admin/')) {
      const authed = await this.isAdminRequest(request);
      if (!authed) {
        return json({ error: 'Autenticação administrativa necessária.' }, 401);
      }

      if (pathname === '/api/admin/overview' && method === 'GET') {
        await this.auditGuildInvitesAndJoins().catch(() => null);
        const db = this.getDb();
        const cfg = this.getEffectiveBotConfig();
        const requestedOrigin = reqUrl.searchParams.get('origin') || undefined;
        const callbackUrl = getAllowedCallbackUrl(requestedOrigin, request);
        const publicSiteUrl = callbackUrl.replace(/\/auth\/callback$/, '');

        const botSnap = await this.getBotSnapshot(false);
        const [guilds, admins, channels] =
          cfg.botToken && botSnap.status === 'online'
            ? await Promise.all([
                listBotGuildsRest(cfg.botToken),
                cfg.guildId ? listGuildAdminsRest(cfg.botToken, cfg.guildId) : Promise.resolve([]),
                cfg.guildId
                  ? listGuildTextChannelsRest(cfg.botToken, cfg.guildId)
                  : Promise.resolve([]),
              ])
            : [[], [], []];

        return json({
          sessions: db.sessions.map((s) => ({
            ...s,
            clientToken: undefined,
            proofs: Object.values(s.proofs).filter(Boolean),
          })),
          keys: db.keys,
          logs: db.logs.slice(0, 120),
          bot: {
            status: botSnap.status,
            botTag: botSnap.botTag,
            applicationId: botSnap.applicationId,
            guildName: botSnap.guildName,
            guildId: botSnap.guildId,
            lastError: botSnap.lastError,
          },
          guildSelectionRequired: !cfg.guildId,
          guilds,
          admins,
          channels,
          config: {
            hasBotToken: Boolean(cfg.botToken),
            botTokenHint: maskSecret(cfg.botToken),
            clientId: cfg.clientId,
            hasClientSecret: Boolean(cfg.clientSecret),
            clientSecretHint: maskSecret(cfg.clientSecret),
            guildId: cfg.guildId,
            keyChannelId: cfg.keyChannelId,
            logChannelId: cfg.logChannelId,
            accessPanelChannelId: cfg.accessPanelChannelId,
            oauthCallbackUrl: callbackUrl,
            interactionsEndpointUrl: `${publicSiteUrl}/api/discord/interactions`,
            discordInteractionsUrl: botSnap.interactionsEndpointUrl,
            interactionsEndpointSynced:
              botSnap.status === 'online' &&
              botSnap.interactionsEndpointUrl === `${publicSiteUrl}/api/discord/interactions`,
            runtimeMode: 'cloudflare',
            envOverrides: {
              botToken: Boolean(this.env.DISCORD_BOT_TOKEN || this.env.BOT_TOKEN),
              clientId: Boolean(this.env.DISCORD_CLIENT_ID || this.env.CLIENT_ID),
              clientSecret: Boolean(this.env.DISCORD_CLIENT_SECRET || this.env.CLIENT_SECRET),
            },
          },
        });
      }

      if (pathname === '/api/admin/guilds' && method === 'GET') {
        const cfg = this.getEffectiveBotConfig();
        const botSnap = await this.getBotSnapshot(false);
        const guilds = cfg.botToken ? await listBotGuildsRest(cfg.botToken) : [];
        return json({
          guilds,
          selectedGuildId: cfg.guildId,
          bot: botSnap,
        });
      }

      if (pathname === '/api/admin/channels' && method === 'GET') {
        const cfg = this.getEffectiveBotConfig();
        const channels =
          cfg.botToken && cfg.guildId
            ? await listGuildTextChannelsRest(cfg.botToken, cfg.guildId)
            : [];
        return json({ channels });
      }

      if (pathname === '/api/admin/select-guild' && method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { guildId?: string };
        const guildId = (body.guildId || '').trim();
        if (!/^\d{15,22}$/.test(guildId)) {
          return json({ error: 'Selecione um servidor Discord válido.' }, 400);
        }

        const cfg = this.getEffectiveBotConfig();
        const guilds = cfg.botToken ? await listBotGuildsRest(cfg.botToken) : [];
        if (guilds.length > 0 && !guilds.some((g) => g.id === guildId)) {
          return json(
            { error: 'O bot não está neste servidor. Adicione o bot primeiro.' },
            404,
          );
        }

        const db = this.getDb();
        db.botConfig.guildId = guildId;
        this.saveDb(db);

        const botSnap = await this.getBotSnapshot(true);
        const appId = botSnap.applicationId || cfg.clientId || '';
        const publicSiteUrl = getAllowedCallbackUrl(undefined, request).replace(
          /\/auth\/callback$/,
          '',
        );
        if (cfg.botToken && appId && botSnap.status === 'online') {
          await this.syncBotInteractionsAndCommands(
            publicSiteUrl,
            cfg.botToken,
            appId,
            guildId,
            botSnap.interactionsEndpointUrl,
          ).catch(() => null);
        }
        const [admins, channels] = cfg.botToken
          ? await Promise.all([
              listGuildAdminsRest(cfg.botToken, guildId),
              listGuildTextChannelsRest(cfg.botToken, guildId),
            ])
          : [[], []];

        this.appendLog(
          'bot_status',
          `Servidor principal selecionado: ${botSnap.guildName || guildId}.`,
          'Admin',
        );
        return json({ ok: true, bot: botSnap, admins, channels });
      }

      if (pathname === '/api/admin/publish-access-panel' && method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          channelId?: string;
          origin?: string;
        };
        const channelId = (body.channelId || '').trim();
        if (!/^\d{15,22}$/.test(channelId)) {
          return json(
            { error: 'Selecione um canal válido para publicar o painel de acesso.' },
            400,
          );
        }

        const callbackUrl = getAllowedCallbackUrl(body.origin, request);
        const publicSiteUrl = callbackUrl.replace(/\/auth\/callback$/, '');

        const db = this.getDb();
        db.botConfig.accessPanelChannelId = channelId;
        db.botConfig.publicSiteUrl = publicSiteUrl;
        this.saveDb(db);

        const cfg = this.getEffectiveBotConfig();
        const result = await publishAccessPanelRest(
          cfg.botToken,
          cfg.guildId,
          channelId,
          publicSiteUrl,
        );
        if (!result.ok) {
          return json({ error: result.error || 'Falha ao publicar painel no canal.' }, 400);
        }

        this.appendLog(
          'bot_status',
          `Painel estilizado de Pedir Acesso publicado (${result.emojisCount ?? 0} emojis personalizados carregados).`,
          'Admin',
        );
        return json({ ok: true, emojisCount: result.emojisCount ?? 0 });
      }

      if (pathname === '/api/admin/keys' && method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          note?: string;
          tier?: string;
          count?: number;
        };
        const note = typeof body.note === 'string' ? body.note : '';
        const tier: AccessTier = body.tier === 'vip' ? 'vip' : 'normal';
        const countRaw = Number(body.count || 1);
        const count = Math.min(Math.max(Number.isFinite(countRaw) ? Math.floor(countRaw) : 1, 1), 10);

        const created = [];
        for (let i = 0; i < count; i++) {
          created.push(this.createAccessKey({ source: 'admin', tier, note }));
        }

        const cfg = this.getEffectiveBotConfig();
        await sendServerLogRest(cfg.botToken, cfg.logChannelId, {
          title: 'Código(s) Gerado(s) pelo Painel ADM',
          color: 0x2b2d31,
          description: `Códigos criados no painel: ${created.map((c) => `\`${c.code}\``).join(', ')} (**${tier.toUpperCase()}**).`,
        });

        return json({ keys: created });
      }

      const revokeMatch = pathname.match(/^\/api\/admin\/keys\/([^/]+)\/revoke$/);
      if (revokeMatch && method === 'POST') {
        const code = decodeURIComponent(revokeMatch[1]);
        const db = this.getDb();
        const target = db.keys.find((k) => k.code === code);
        if (!target) return json({ error: 'Chave não encontrada.' }, 404);
        if (target.status !== 'active') {
          return json({ error: 'Somente chaves ativas podem ser revogadas.' }, 400);
        }
        target.status = 'revoked';
        this.saveDb(db);
        this.appendLog('key_created', `Chave ${target.code} revogada pela administração.`, 'Admin');
        return json({ ok: true });
      }

      const adminSessionMatch = pathname.match(
        /^\/api\/admin\/sessions\/([^/]+)\/(approve|resend-dm|reject|ban)$/,
      );
      if (adminSessionMatch && method === 'POST') {
        const sessionId = decodeURIComponent(adminSessionMatch[1]);
        const action = adminSessionMatch[2];

        if (action === 'approve') {
          const db = this.getDb();
          const session = db.sessions.find((s) => s.id === sessionId);
          if (!session) return json({ error: 'Sessão não encontrada.' }, 404);
          if (!session.discordUserId) {
            return json(
              { error: 'O candidato ainda não conectou a conta do Discord ao bot.' },
              400,
            );
          }
          if (session.status === 'banned') {
            return json({ error: 'Sessão já foi banida pelo sistema Anti-Leak.' }, 400);
          }

          session.status = 'approved';
          session.rejectReason = null;
          session.updatedAt = new Date().toISOString();
          this.saveDb(db);

          this.appendLog(
            'approved',
            `Sessão ${session.keyCode} (${session.discordUsername || session.discordUserId}) aprovada pela administração.`,
            'Admin',
            session.id,
          );

          const dmResult = await this.sendApprovalDm(session.id);
          const cfg = this.getEffectiveBotConfig();
          await sendServerLogRest(cfg.botToken, cfg.logChannelId, {
            title: 'Código Aceito e Aprovado (Painel Web)',
            color: 0x2b2d31,
            description: `O código \`${session.keyCode}\` (**${session.tier.toUpperCase()}**) de <@${session.discordUserId}> (**${session.discordUsername || session.discordUserId}**) foi **aceito** pela administração.`,
          });

          return json({ ok: true, dmSent: dmResult.sent, dmError: dmResult.error });
        }

        if (action === 'resend-dm') {
          const dmResult = await this.sendApprovalDm(sessionId);
          return json({ ok: dmResult.sent, dmSent: dmResult.sent, dmError: dmResult.error });
        }

        if (action === 'reject') {
          const db = this.getDb();
          const session = db.sessions.find((s) => s.id === sessionId);
          if (!session) return json({ error: 'Sessão não encontrada.' }, 404);
          const body = (await request.json().catch(() => ({}))) as { reason?: string };
          const reason =
            typeof body.reason === 'string' && body.reason.trim()
              ? body.reason.trim().slice(0, 240)
              : 'Provas recusadas pela administração.';

          await this.revokeInviteAndOptionallyBan(session.id, false, reason);
          const dbAfter = this.getDb();
          const updated = dbAfter.sessions.find((s) => s.id === sessionId);
          if (updated) {
            updated.status = 'rejected';
            updated.rejectReason = reason;
            updated.updatedAt = new Date().toISOString();
            this.saveDb(dbAfter);
          }
          this.appendLog('rejected', `Sessão ${session.keyCode} rejeitada. Motivo: ${reason}`, 'Admin', session.id);
          const cfg = this.getEffectiveBotConfig();
          await sendServerLogRest(cfg.botToken, cfg.logChannelId, {
            title: 'Código Rejeitado (Painel Web)',
            color: 0x2b2d31,
            description: `O pedido do código \`${session.keyCode}\` foi rejeitado. Motivo: ${reason}`,
          });
          return json({ ok: true });
        }

        if (action === 'ban') {
          const body = (await request.json().catch(() => ({}))) as { reason?: string };
          const reason =
            typeof body.reason === 'string' && body.reason.trim()
              ? body.reason.trim().slice(0, 240)
              : 'Banimento manual pela administração s4Tan.';
          await this.revokeInviteAndOptionallyBan(sessionId, true, reason);
          return json({ ok: true });
        }
      }

      if (pathname === '/api/admin/bot-config' && method === 'POST') {
        const db = this.getDb();
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

        if (typeof body.botToken === 'string' && body.botToken.trim()) {
          db.botConfig.botToken = body.botToken.trim();
        }
        if (typeof body.clientId === 'string' && body.clientId.trim()) {
          db.botConfig.clientId = body.clientId.trim();
        }
        if (typeof body.clientSecret === 'string' && body.clientSecret.trim()) {
          db.botConfig.clientSecret = body.clientSecret.trim();
        }
        if (typeof body.publicKey === 'string' && body.publicKey.trim()) {
          db.botConfig.publicKey = body.publicKey.trim();
        }
        if (typeof body.guildId === 'string' && body.guildId.trim()) {
          db.botConfig.guildId = body.guildId.trim();
        }
        if (typeof body.keyChannelId === 'string') {
          db.botConfig.keyChannelId = body.keyChannelId.trim();
        }
        if (typeof body.logChannelId === 'string') {
          db.botConfig.logChannelId = body.logChannelId.trim();
        }
        if (typeof body.accessPanelChannelId === 'string') {
          db.botConfig.accessPanelChannelId = body.accessPanelChannelId.trim();
        }

        const requestedOrigin = typeof body.origin === 'string' ? body.origin : undefined;
        const publicSiteUrl = getAllowedCallbackUrl(requestedOrigin, request).replace(
          /\/auth\/callback$/,
          '',
        );
        db.botConfig.publicSiteUrl = publicSiteUrl;

        // Auto-discover Application ID, Bot User ID and Public Key directly from Discord REST
        if (db.botConfig.botToken) {
          try {
            const identity = await fetchBotIdentityAndVerifyKey(db.botConfig.botToken);
            if (identity.ok) {
              if (
                identity.applicationId &&
                (!db.botConfig.clientId || db.botConfig.clientId === DEFAULT_CLIENT_ID)
              ) {
                db.botConfig.clientId = identity.applicationId;
              }
              if (identity.verifyKey) {
                db.botConfig.publicKey = identity.verifyKey;
              }
              if (identity.botUserId) {
                db.botConfig.botUserId = identity.botUserId;
              }
            }
          } catch {
            // Auto-discovery non-fatal
          }
        }
        if (!db.botConfig.clientId) {
          db.botConfig.clientId = DEFAULT_CLIENT_ID;
        }

        // Save BEFORE syncing Interactions Endpoint URL so PING signature verification succeeds immediately
        this.saveDb(db);
        this.appendLog('bot_status', 'Configurações do bot e canais salvas no banco (SQLite).', 'Admin');

        const bot = await this.getBotSnapshot(true);
        const cfg = this.getEffectiveBotConfig();
        const appId = bot.applicationId || cfg.clientId || '';
        let syncResult: {
          interactionsOk: boolean;
          interactionsError: string | null;
          commandsOk: boolean;
          commandsError: string | null;
        } | null = null;

        if (cfg.botToken && appId && bot.status === 'online') {
          syncResult = await this.syncBotInteractionsAndCommands(
            publicSiteUrl,
            cfg.botToken,
            appId,
            cfg.guildId,
            bot.interactionsEndpointUrl,
          );
          if (syncResult.interactionsOk) {
            await this.getBotSnapshot(true);
          }
        }

        return json({ ok: true, bot, syncResult });
      }

      if (pathname === '/api/admin/bot-reconnect' && method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { origin?: string };
        const publicSiteUrl = getAllowedCallbackUrl(body.origin, request).replace(
          /\/auth\/callback$/,
          '',
        );
        const db = this.getDb();
        db.botConfig.publicSiteUrl = publicSiteUrl;
        this.saveDb(db);

        const bot = await this.getBotSnapshot(true);
        const cfg = this.getEffectiveBotConfig();
        const appId = bot.applicationId || cfg.clientId || '';
        let syncResult: {
          interactionsOk: boolean;
          interactionsError: string | null;
          commandsOk: boolean;
          commandsError: string | null;
        } | null = null;

        if (cfg.botToken && appId && bot.status === 'online') {
          syncResult = await this.syncBotInteractionsAndCommands(
            publicSiteUrl,
            cfg.botToken,
            appId,
            cfg.guildId,
            bot.interactionsEndpointUrl,
          );
          if (syncResult.interactionsOk) {
            await this.getBotSnapshot(true);
          }
        }
        return json({ ok: true, bot, syncResult });
      }
    }

    return json({ error: 'Rota da API não encontrada.' }, 404);
  }
}
