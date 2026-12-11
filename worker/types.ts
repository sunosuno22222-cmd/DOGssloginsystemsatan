export interface SqlStorageCursor<T = Record<string, unknown>> {
  toArray(): T[];
  one(): T;
}

export interface SqlStorage {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlStorageCursor<T>;
}

export interface DurableObjectStorage {
  sql: SqlStorage;
}

export interface DurableObjectState {
  storage: DurableObjectStorage;
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
  waitUntil(promise: Promise<unknown>): void;
}

export interface DurableObjectStub {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

export interface WorkerAssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface ScheduledController {
  cron: string;
  scheduledTime: number;
  noRetry(): void;
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface WorkerEnv {
  ASSETS: WorkerAssetsBinding;
  S4TAN_DO: DurableObjectNamespace;
  DISCORD_BOT_TOKEN?: string;
  BOT_TOKEN?: string;
  DISCORD_CLIENT_ID?: string;
  CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  CLIENT_SECRET?: string;
  DISCORD_PUBLIC_KEY?: string;
  ADMIN_PASSKEY?: string;
  SESSION_SECRET?: string;
}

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
  publicKey?: string;
  botUserId?: string;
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
  knownInviteUses?: Record<string, number>;
}
