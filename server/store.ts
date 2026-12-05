import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type KeySource = 'discord_channel' | 'website_self' | 'admin';
export type KeyStatus = 'active' | 'used' | 'revoked';
export type AccessTier = 'normal' | 'vip';

export type ProofSlotKey =
  | 'bw'
  | 'bw_corte_1'
  | 'bw_corte_2'
  | 'dog_satan'
  | 'zenith_s4tan'
  | 'nd_s4tan'
  | 'lilith_s4tan';

export type SessionStatus =
  | 'awaiting_upload'
  | 'awaiting_discord'
  | 'pending_review'
  | 'approved'
  | 'dm_sent'
  | 'link_issued'
  | 'entered'
  | 'rejected'
  | 'banned';

export type LogType =
  | 'key_created'
  | 'session_opened'
  | 'proofs_uploaded'
  | 'discord_connected'
  | 'approved'
  | 'dm_sent'
  | 'link_claimed'
  | 'member_entered'
  | 'invite_deleted'
  | 'anti_leak_ban'
  | 'rejected'
  | 'bot_status';

export interface AccessKeyRecord {
  code: string;
  tier: AccessTier;
  source: KeySource;
  createdByDiscordId: string | null;
  createdByDiscordTag: string | null;
  note: string;
  status: KeyStatus;
  sessionId: string | null;
  createdAt: string;
}

export interface ProofFile {
  slot: ProofSlotKey;
  label: string;
  filename: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

export interface VerificationSession {
  id: string;
  clientToken: string;
  keyCode: string;
  tier: AccessTier;
  status: SessionStatus;
  proofs: Partial<Record<ProofSlotKey, ProofFile>>;
  discordUserId: string | null;
  discordUsername: string | null;
  discordAvatar: string | null;
  dmMessageId: string | null;
  inviteMessageId: string | null;
  dmError: string | null;
  inviteCode: string | null;
  inviteUrl: string | null;
  inviteDeleted: boolean;
  joinedUserIds: string[];
  rejectReason: string | null;
  banReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SecurityLog {
  id: string;
  type: LogType;
  message: string;
  actor: string;
  sessionId: string | null;
  createdAt: string;
}

export interface BotConfigStored {
  botToken: string;
  clientId: string;
  clientSecret: string;
  guildId: string;
  keyChannelId: string;
  logChannelId: string;
  accessPanelChannelId: string;
  publicSiteUrl?: string;
}

export interface TicketChannelRecord {
  channelId: string;
  userId: string;
  createdAt: string;
}

export interface PendingDiscordCode {
  code: string;
  discordUserId: string;
  discordUsername: string;
  discordAvatar: string | null;
  discordToken: string;
  purpose?: 'self_key' | 'session';
  sessionId?: string | null;
  sessionClientToken?: string | null;
  expiresAt: number;
}

export interface DatabaseSchema {
  keys: AccessKeyRecord[];
  sessions: VerificationSession[];
  logs: SecurityLog[];
  botConfig: BotConfigStored;
  adminPasskeyHash: string | null;
  pendingDiscordCodes: PendingDiscordCode[];
  ticketChannels: TicketChannelRecord[];
  signingSecret?: string;
}

export interface ProofSlotMeta {
  slot: ProofSlotKey;
  title: string;
  requirement: string;
}

const PLAQUINHA_SLOTS: ReadonlyArray<ProofSlotMeta> = [
  {
    slot: 'dog_satan',
    title: 'Plaquinha 1 — dog Satan',
    requirement: 'Plaquinha visível escrita exatamente: dog Satan',
  },
  {
    slot: 'zenith_s4tan',
    title: 'Plaquinha 2 — zenith s4Tan',
    requirement: 'Plaquinha visível escrita exatamente: zenith s4Tan',
  },
  {
    slot: 'nd_s4tan',
    title: 'Plaquinha 3 — nd s4Tan',
    requirement: 'Plaquinha visível escrita exatamente: nd s4Tan',
  },
  {
    slot: 'lilith_s4tan',
    title: 'Plaquinha 4 — lilith s4Tan',
    requirement: 'Plaquinha visível escrita exatamente: lilith s4Tan',
  },
];

export const NORMAL_PROOF_SLOTS: ReadonlyArray<ProofSlotMeta> = [
  {
    slot: 'bw',
    title: 'Foto 1 — BW',
    requirement: 'Foto BW nítida de verificação principal.',
  },
  ...PLAQUINHA_SLOTS,
];

export const VIP_PROOF_SLOTS: ReadonlyArray<ProofSlotMeta> = [
  {
    slot: 'bw_corte_1',
    title: 'Foto 1 — BW Corte 1 (VIP)',
    requirement: 'Envie a 1ª foto BW corte.',
  },
  {
    slot: 'bw_corte_2',
    title: 'Foto 2 — BW Corte 2 (VIP)',
    requirement: 'Envie a 2ª foto BW corte.',
  },
  ...PLAQUINHA_SLOTS,
];

export const ALL_PROOF_SLOTS: ReadonlyArray<ProofSlotMeta> = [
  {
    slot: 'bw',
    title: 'Foto 1 — BW',
    requirement: 'Foto BW nítida de verificação principal.',
  },
  {
    slot: 'bw_corte_1',
    title: 'Foto 1 — BW Corte 1 (VIP)',
    requirement: 'Envie a 1ª foto BW corte.',
  },
  {
    slot: 'bw_corte_2',
    title: 'Foto 2 — BW Corte 2 (VIP)',
    requirement: 'Envie a 2ª foto BW corte.',
  },
  ...PLAQUINHA_SLOTS,
];

export const PROOF_SLOTS = NORMAL_PROOF_SLOTS;

export function getProofSlotsForTier(tier: AccessTier): ReadonlyArray<ProofSlotMeta> {
  return tier === 'vip' ? VIP_PROOF_SLOTS : NORMAL_PROOF_SLOTS;
}

const DATA_ROOT = path.resolve(process.cwd(), process.env.DATA_DIR || 'data');
export const UPLOADS_DIR = path.resolve(DATA_ROOT, 'uploads');
const DB_FILE = path.resolve(DATA_ROOT, 's4tan-db.json');

function ensureDirectories(): void {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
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
      guildId: '',
      keyChannelId: '',
      logChannelId: '',
      accessPanelChannelId: '',
      publicSiteUrl: '',
    },
    adminPasskeyHash: null,
    pendingDiscordCodes: [],
    ticketChannels: [],
  };
}

let cachedDb: DatabaseSchema | null = null;

export function getDb(): DatabaseSchema {
  if (cachedDb) return cachedDb;
  ensureDirectories();
  if (!fs.existsSync(DB_FILE)) {
    cachedDb = createInitialDb();
    saveDb(cachedDb);
    return cachedDb;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DatabaseSchema>;
    const base = createInitialDb();
    cachedDb = {
      keys: Array.isArray(parsed.keys)
        ? parsed.keys.map((k) => ({ ...k, tier: k.tier === 'vip' ? 'vip' : 'normal' }))
        : base.keys,
      sessions: Array.isArray(parsed.sessions)
        ? parsed.sessions.map((s) => ({ ...s, tier: s.tier === 'vip' ? 'vip' : 'normal' }))
        : base.sessions,
      logs: Array.isArray(parsed.logs) ? parsed.logs : base.logs,
      botConfig: {
        ...base.botConfig,
        ...(parsed.botConfig || {}),
      },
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
    };
  } catch {
    cachedDb = createInitialDb();
    saveDb(cachedDb);
  }
  return cachedDb;
}

export function saveDb(db: DatabaseSchema): void {
  ensureDirectories();
  cachedDb = db;
  const tmpFile = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

export function appendLog(
  type: LogType,
  message: string,
  actor: string,
  sessionId: string | null = null,
): SecurityLog {
  const db = getDb();
  const entry: SecurityLog = {
    id: crypto.randomUUID(),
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
  saveDb(db);
  return entry;
}

export function generateKeyCode(tier: AccessTier = 'normal'): string {
  const part = () => crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${tier === 'vip' ? 'VIP' : 'S4T'}-${part()}-${part()}-${part()}`;
}

export function createAccessKey(params: {
  source: KeySource;
  tier?: AccessTier;
  createdByDiscordId?: string | null;
  createdByDiscordTag?: string | null;
  note?: string;
}): AccessKeyRecord {
  const tier: AccessTier = params.tier === 'vip' ? 'vip' : 'normal';
  const db = getDb();
  let code = generateKeyCode(tier);
  while (db.keys.some((k) => k.code === code)) {
    code = generateKeyCode(tier);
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
  saveDb(db);
  appendLog(
    'key_created',
    `Chave ${record.code} (${tier.toUpperCase()}) gerada (${record.source}).`,
    record.createdByDiscordTag || record.source,
    null,
  );
  return record;
}

function cleanEnvSecret(value: string | undefined): string {
  const trimmed = (value || '').trim();
  if (!trimmed || trimmed.startsWith('MY_DISCORD_')) return '';
  return trimmed;
}

export const DEFAULT_ADMIN_PASSKEY = 'laladulol123A@';
export const DEFAULT_CLIENT_ID = '1578796992849641492';
export const DEFAULT_CLOUDFLARE_ORIGIN = 'https://s4tanlogin.blublucacinhalaranja.workers.dev';

export function getEffectiveBotConfig(): BotConfigStored {
  const db = getDb();
  return {
    botToken:
      cleanEnvSecret(process.env.DISCORD_BOT_TOKEN) ||
      cleanEnvSecret(process.env.BOT_TOKEN) ||
      (db.botConfig.botToken || '').trim(),
    clientId:
      cleanEnvSecret(process.env.DISCORD_CLIENT_ID) ||
      cleanEnvSecret(process.env.CLIENT_ID) ||
      (db.botConfig.clientId || '').trim() ||
      DEFAULT_CLIENT_ID,
    clientSecret:
      cleanEnvSecret(process.env.DISCORD_CLIENT_SECRET) ||
      cleanEnvSecret(process.env.CLIENT_SECRET) ||
      (db.botConfig.clientSecret || '').trim(),
    guildId: (db.botConfig.guildId || '').trim(),
    keyChannelId: (db.botConfig.keyChannelId || '').trim(),
    logChannelId: (db.botConfig.logChannelId || '').trim(),
    accessPanelChannelId: (db.botConfig.accessPanelChannelId || '').trim(),
    publicSiteUrl: (db.botConfig.publicSiteUrl || '').trim() || DEFAULT_CLOUDFLARE_ORIGIN,
  };
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 6) return '••••••';
  return `••••••••${value.slice(-4)}`;
}

// Signing secret stays strictly on server (process.env.SESSION_SECRET or persisted in DB)
function getSigningSecret(): string {
  const envSecret = (process.env.SESSION_SECRET || '').trim();
  if (envSecret) return envSecret;
  const db = getDb();
  if (!db.signingSecret) {
    db.signingSecret = crypto.randomBytes(32).toString('hex');
    saveDb(db);
  }
  return db.signingSecret;
}

export function signPayload(payload: object, expiresInSeconds = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifySignedPayload<T extends { exp?: number }>(token: string): T | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(body)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    if (typeof parsed.exp === 'number' && parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function hashPasskey(passkey: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passkey, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyScryptHash(passkey: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  const derived = crypto.scryptSync(passkey, salt, 64);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function verifyConstantTimeText(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function createPendingDiscordCode(params: {
  discordUserId: string;
  discordUsername: string;
  discordAvatar: string | null;
  discordToken: string;
  purpose?: 'self_key' | 'session';
  sessionId?: string | null;
  sessionClientToken?: string | null;
}): string {
  const db = getDb();
  const now = Date.now();
  db.pendingDiscordCodes = db.pendingDiscordCodes.filter((c) => c.expiresAt > now);

  let code = `DC-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  while (db.pendingDiscordCodes.some((c) => c.code === code)) {
    code = `DC-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  }

  db.pendingDiscordCodes.push({
    code,
    discordUserId: params.discordUserId,
    discordUsername: params.discordUsername,
    discordAvatar: params.discordAvatar,
    discordToken: params.discordToken,
    purpose: params.purpose,
    sessionId: params.sessionId ?? null,
    sessionClientToken: params.sessionClientToken ?? null,
    expiresAt: now + 10 * 60 * 1000,
  });
  saveDb(db);
  return code;
}

export function redeemPendingDiscordCode(rawCode: string): PendingDiscordCode | null {
  const clean = rawCode.trim().toUpperCase();
  if (!clean) return null;
  const db = getDb();
  const now = Date.now();
  db.pendingDiscordCodes = db.pendingDiscordCodes.filter((c) => c.expiresAt > now);
  const idx = db.pendingDiscordCodes.findIndex((c) => c.code === clean);
  if (idx === -1) {
    saveDb(db);
    return null;
  }
  const [found] = db.pendingDiscordCodes.splice(idx, 1);
  saveDb(db);
  return found;
}

