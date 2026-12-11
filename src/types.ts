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

export interface ProofItem {
  slot: ProofSlotKey;
  label: string;
  filename: string;
  size: number;
  uploadedAt: string;
}

export interface CandidateSession {
  id: string;
  keyCode: string;
  tier: AccessTier;
  status: SessionStatus;
  proofs: ProofItem[];
  discordUserId: string | null;
  discordUsername: string | null;
  discordAvatar: string | null;
  dmError: string | null;
  inviteDeleted: boolean;
  rejectReason: string | null;
  banReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DiscordUserSummary {
  id: string;
  username: string;
  avatar: string | null;
}

export interface AccessKeyItem {
  code: string;
  tier: AccessTier;
  source: 'discord_channel' | 'website_self' | 'admin';
  createdByDiscordId: string | null;
  createdByDiscordTag: string | null;
  note: string;
  status: 'active' | 'used' | 'revoked';
  sessionId: string | null;
  createdAt: string;
}

export interface AdminSessionItem extends CandidateSession {
  dmMessageId: string | null;
  inviteCode: string | null;
  inviteUrl: string | null;
  joinedUserIds: string[];
}

export interface SecurityLogItem {
  id: string;
  type: string;
  message: string;
  actor: string;
  sessionId: string | null;
  createdAt: string;
}

export interface BotStatusInfo {
  status: 'unconfigured' | 'connecting' | 'online' | 'error';
  botTag: string | null;
  applicationId?: string | null;
  guildName: string | null;
  guildId: string | null;
  lastError: string | null;
}

export interface BotGuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  memberCount: number;
}

export interface GuildAdminSummary {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface GuildChannelSummary {
  id: string;
  name: string;
  categoryName: string | null;
}

export interface AdminOverviewData {
  sessions: AdminSessionItem[];
  keys: AccessKeyItem[];
  logs: SecurityLogItem[];
  bot: BotStatusInfo;
  guildSelectionRequired: boolean;
  guilds: BotGuildSummary[];
  admins: GuildAdminSummary[];
  channels: GuildChannelSummary[];
  config: {
    hasBotToken: boolean;
    botTokenHint: string;
    clientId: string;
    hasClientSecret: boolean;
    clientSecretHint: string;
    guildId: string;
    keyChannelId: string;
    logChannelId: string;
    accessPanelChannelId: string;
    oauthCallbackUrl: string;
    interactionsEndpointUrl?: string;
    discordInteractionsUrl?: string | null;
    interactionsEndpointSynced?: boolean;
    runtimeMode?: 'cloudflare' | 'node';
    envOverrides: {
      botToken: boolean;
      clientId: boolean;
      clientSecret: boolean;
    };
  };
}

export interface ProofSlotConfigItem {
  slot: ProofSlotKey;
  title: string;
  plateText: string;
  hint: string;
}

const PLAQUINHA_SLOT_CONFIG: ReadonlyArray<ProofSlotConfigItem> = [
  {
    slot: 'dog_satan',
    title: 'Plaquinha 1',
    plateText: 'dog Satan',
    hint: 'Escrita legível: dog Satan',
  },
  {
    slot: 'zenith_s4tan',
    title: 'Plaquinha 2',
    plateText: 'zenith s4Tan',
    hint: 'Escrita legível: zenith s4Tan',
  },
  {
    slot: 'nd_s4tan',
    title: 'Plaquinha 3',
    plateText: 'nd s4Tan',
    hint: 'Escrita legível: nd s4Tan',
  },
  {
    slot: 'lilith_s4tan',
    title: 'Plaquinha 4',
    plateText: 'lilith s4Tan',
    hint: 'Escrita legível: lilith s4Tan',
  },
];

export const NORMAL_PROOF_SLOTS: ReadonlyArray<ProofSlotConfigItem> = [
  {
    slot: 'bw',
    title: 'Foto 1 — BW',
    plateText: 'Verificação BW',
    hint: 'Envie a imagem BW principal nítida e sem cortes.',
  },
  ...PLAQUINHA_SLOT_CONFIG,
];

export const VIP_PROOF_SLOTS: ReadonlyArray<ProofSlotConfigItem> = [
  {
    slot: 'bw_corte_1',
    title: 'Foto 1 — BW Corte 1',
    plateText: 'BW Corte 1 (VIP)',
    hint: 'Envie a 1ª foto BW corte.',
  },
  {
    slot: 'bw_corte_2',
    title: 'Foto 2 — BW Corte 2',
    plateText: 'BW Corte 2 (VIP)',
    hint: 'Envie a 2ª foto BW corte.',
  },
  ...PLAQUINHA_SLOT_CONFIG,
];

export const PROOF_SLOT_CONFIG = NORMAL_PROOF_SLOTS;

export function getProofSlotConfigForTier(tier: AccessTier): ReadonlyArray<ProofSlotConfigItem> {
  return tier === 'vip' ? VIP_PROOF_SLOTS : NORMAL_PROOF_SLOTS;
}

export function formatStatusLabel(status: SessionStatus): string {
  switch (status) {
    case 'awaiting_upload':
      return 'Aguardando Imagens';
    case 'awaiting_discord':
      return 'Conectar Discord';
    case 'pending_review':
      return 'Aguardando Análise';
    case 'approved':
      return 'Aprovado (DM pendente)';
    case 'dm_sent':
      return 'DM Enviada — Aguardando Clique';
    case 'link_issued':
      return 'Link Gerado (Uso Único)';
    case 'entered':
      return 'Entrou no Servidor';
    case 'rejected':
      return 'Rejeitado';
    case 'banned':
      return 'Banido (Anti-Leak)';
  }
}
