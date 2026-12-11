import { buildEmojiDataUri, EMOJI_NAMES, type CustomEmojiKey } from './emojis.ts';
import type { VerificationSession } from './types.ts';

const DISCORD_API = 'https://discord.com/api/v10';

export interface DiscordRestResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  errorText?: string;
}

export async function discordRest<T>(
  botToken: string,
  path: string,
  init: RequestInit = {},
): Promise<DiscordRestResult<T>> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bot ${botToken}`);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const res = await fetch(`${DISCORD_API}${path}`, { ...init, headers });
    if (res.status === 204) {
      return { ok: true, status: 204, data: null };
    }
    const text = await res.text();
    let parsed: T | null = null;
    try {
      parsed = text ? (JSON.parse(text) as T) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg =
        (parsed as { message?: string } | null)?.message ||
        text.slice(0, 200) ||
        `HTTP ${res.status}`;
      return { ok: false, status: res.status, data: parsed, errorText: msg };
    }
    return { ok: true, status: res.status, data: parsed };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      errorText: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function fetchBotIdentityAndVerifyKey(botToken: string): Promise<{
  ok: boolean;
  botUserId: string | null;
  botTag: string | null;
  applicationId: string | null;
  verifyKey: string | null;
  interactionsEndpointUrl: string | null;
  error: string | null;
}> {
  const [meRes, appRes] = await Promise.all([
    discordRest<{ id: string; username: string; discriminator?: string }>(
      botToken,
      '/users/@me',
    ),
    discordRest<{ id: string; verify_key?: string; interactions_endpoint_url?: string | null }>(
      botToken,
      '/applications/@me',
    ),
  ]);

  if (!meRes.ok || !meRes.data) {
    return {
      ok: false,
      botUserId: null,
      botTag: null,
      applicationId: null,
      verifyKey: null,
      interactionsEndpointUrl: null,
      error: meRes.errorText || 'Token do bot inválido.',
    };
  }

  const discrim =
    meRes.data.discriminator && meRes.data.discriminator !== '0'
      ? `#${meRes.data.discriminator}`
      : '';

  return {
    ok: true,
    botUserId: meRes.data.id,
    botTag: `${meRes.data.username}${discrim}`,
    applicationId: appRes.data?.id || meRes.data.id,
    verifyKey: appRes.data?.verify_key || null,
    interactionsEndpointUrl: appRes.data?.interactions_endpoint_url || null,
    error: null,
  };
}

export async function syncInteractionsEndpointRest(
  botToken: string,
  interactionsEndpointUrl: string,
): Promise<{ ok: boolean; alreadySynced?: boolean; error?: string }> {
  if (!botToken || !interactionsEndpointUrl) {
    return { ok: false, error: 'Bot Token ou URL de interações ausente.' };
  }
  const res = await discordRest<{ interactions_endpoint_url?: string | null }>(
    botToken,
    '/applications/@me',
    {
      method: 'PATCH',
      body: JSON.stringify({
        interactions_endpoint_url: interactionsEndpointUrl,
      }),
    },
  );
  if (!res.ok) {
    return { ok: false, error: res.errorText || `Erro HTTP ${res.status}` };
  }
  return { ok: true };
}

export interface BotGuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  memberCount: number;
}

export async function listBotGuildsRest(botToken: string): Promise<BotGuildSummary[]> {
  const listRes = await discordRest<
    Array<{ id: string; name: string; icon: string | null; approximate_member_count?: number }>
  >(botToken, '/users/@me/guilds?with_counts=true');
  if (!listRes.ok || !Array.isArray(listRes.data)) return [];

  return listRes.data
    .map((g) => ({
      id: g.id,
      name: g.name,
      iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
      memberCount: g.approximate_member_count ?? 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface GuildChannelSummary {
  id: string;
  name: string;
  categoryName: string | null;
}

interface RawDiscordChannel {
  id: string;
  name?: string;
  type: number;
  position?: number;
  parent_id?: string | null;
  permission_overwrites?: unknown[];
}

export async function listGuildTextChannelsRest(
  botToken: string,
  guildId: string,
): Promise<GuildChannelSummary[]> {
  if (!guildId) return [];
  const res = await discordRest<RawDiscordChannel[]>(botToken, `/guilds/${guildId}/channels`);
  if (!res.ok || !Array.isArray(res.data)) return [];

  const categories = new Map<string, string>();
  for (const ch of res.data) {
    if (ch.type === 4 && ch.name) {
      categories.set(ch.id, ch.name);
    }
  }

  return res.data
    .filter((ch) => ch.type === 0 && ch.name)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((ch) => ({
      id: ch.id,
      name: ch.name || ch.id,
      categoryName: ch.parent_id ? categories.get(ch.parent_id) || null : null,
    }));
}

interface RawGuild {
  id: string;
  name: string;
  owner_id: string;
  system_channel_id?: string | null;
  roles: Array<{ id: string; permissions: string }>;
}

export interface RawGuildMember {
  user?: {
    id: string;
    username: string;
    global_name?: string | null;
    avatar?: string | null;
    bot?: boolean;
  };
  nick?: string | null;
  roles: string[];
  joined_at?: string;
}

export interface GuildAdminSummary {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export function memberHasAdminRole(
  guild: RawGuild,
  member: { userId: string; roles: string[] },
): boolean {
  if (member.userId === guild.owner_id) return true;
  const adminRoleIds = new Set(
    guild.roles
      .filter((r) => (BigInt(r.permissions || '0') & 8n) === 8n)
      .map((r) => r.id),
  );
  return member.roles.some((rid) => adminRoleIds.has(rid));
}

export async function listGuildAdminsRest(
  botToken: string,
  guildId: string,
): Promise<GuildAdminSummary[]> {
  if (!guildId) return [];
  const [guildRes, membersRes] = await Promise.all([
    discordRest<RawGuild>(botToken, `/guilds/${guildId}`),
    discordRest<RawGuildMember[]>(botToken, `/guilds/${guildId}/members?limit=1000`),
  ]);
  if (!guildRes.ok || !guildRes.data || !membersRes.ok || !Array.isArray(membersRes.data)) {
    return [];
  }

  const guild = guildRes.data;
  return membersRes.data
    .filter((m) => m.user && !m.user.bot && memberHasAdminRole(guild, { userId: m.user.id, roles: m.roles || [] }))
    .map((m) => {
      const u = m.user!;
      return {
        id: u.id,
        username: u.username,
        displayName: m.nick || u.global_name || u.username,
        avatarUrl: u.avatar
          ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128`
          : null,
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export async function isUserGuildAdminRest(
  botToken: string,
  guildId: string,
  userId: string,
): Promise<boolean> {
  const [guildRes, memberRes] = await Promise.all([
    discordRest<RawGuild>(botToken, `/guilds/${guildId}`),
    discordRest<RawGuildMember>(botToken, `/guilds/${guildId}/members/${userId}`),
  ]);
  if (!guildRes.ok || !guildRes.data || !memberRes.ok || !memberRes.data) return false;
  return memberHasAdminRole(guildRes.data, { userId, roles: memberRes.data.roles || [] });
}

export async function registerSlashCommandsRest(
  botToken: string,
  applicationId: string,
  guildId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!botToken || !applicationId) {
    return { ok: false, error: 'Application ID ou Bot Token ausente.' };
  }
  const commands = [
    {
      name: 'gerar-key',
      description: 'Gera uma chave de acesso s4Tan para enviar ao candidato.',
      options: [
        {
          type: 3,
          name: 'tipo',
          description: 'Tipo de membro (Normal ou VIP)',
          required: false,
          choices: [
            { name: 'Membro Normal (1 BW + 4 plaquinhas)', value: 'normal' },
            { name: 'Membro VIP (2 BW corte + 4 plaquinhas)', value: 'vip' },
          ],
        },
        {
          type: 3,
          name: 'observacao',
          description: 'Identificação opcional do candidato',
          required: false,
        },
      ],
    },
    {
      name: 'status-s4tan',
      description: 'Mostra o resumo das sessões de verificação s4Tan.',
      default_member_permissions: '32', // MANAGE_GUILD
    },
  ];

  const globalRes = await discordRest(botToken, `/applications/${applicationId}/commands`, {
    method: 'PUT',
    body: JSON.stringify(commands),
  });

  if (guildId) {
    const guildRes = await discordRest(
      botToken,
      `/applications/${applicationId}/guilds/${guildId}/commands`,
      {
        method: 'PUT',
        body: JSON.stringify(commands),
      },
    );
    if (!guildRes.ok) {
      return { ok: false, error: guildRes.errorText || `Erro HTTP ${guildRes.status}` };
    }
  } else if (!globalRes.ok) {
    return { ok: false, error: globalRes.errorText || `Erro HTTP ${globalRes.status}` };
  }

  return { ok: true };
}

export interface EmojiRef {
  id: string;
  name: string;
}

export type CustomEmojiMap = Record<CustomEmojiKey, EmojiRef | null>;

export async function ensureGuildCustomEmojisRest(
  botToken: string,
  guildId: string,
): Promise<CustomEmojiMap> {
  const result: CustomEmojiMap = {
    caderno: null,
    botao: null,
    vip: null,
    selo: null,
  };

  const existingRes = await discordRest<Array<{ id: string; name: string }>>(
    botToken,
    `/guilds/${guildId}/emojis`,
  );
  const existing = existingRes.ok && Array.isArray(existingRes.data) ? existingRes.data : [];

  for (const key of Object.keys(EMOJI_NAMES) as CustomEmojiKey[]) {
    const name = EMOJI_NAMES[key];
    const found = existing.find((e) => e.name === name);
    if (found) {
      result[key] = { id: found.id, name: found.name };
      continue;
    }

    const image = buildEmojiDataUri(key);
    const created = await discordRest<{ id: string; name: string }>(
      botToken,
      `/guilds/${guildId}/emojis`,
      {
        method: 'POST',
        body: JSON.stringify({ name, image }),
      },
    );
    if (created.ok && created.data) {
      result[key] = { id: created.data.id, name: created.data.name };
    }
  }

  return result;
}

export function fmtEmoji(emoji: EmojiRef | null, fallback = '•'): string {
  if (!emoji) return fallback;
  return `<:${emoji.name}:${emoji.id}>`;
}

export async function sendChannelMessageRest(
  botToken: string,
  channelId: string,
  payload: Record<string, unknown>,
): Promise<DiscordRestResult<{ id: string }>> {
  return discordRest<{ id: string }>(botToken, `/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function sendServerLogRest(
  botToken: string,
  logChannelId: string,
  params: {
    title: string;
    description: string;
    color?: number;
    fields?: Array<{ name: string; value: string; inline?: boolean }>;
  },
): Promise<void> {
  if (!botToken || !logChannelId) return;
  await sendChannelMessageRest(botToken, logChannelId, {
    embeds: [
      {
        title: params.title,
        description: params.description,
        color: params.color ?? 0x2b2d31,
        fields: params.fields,
        timestamp: new Date().toISOString(),
      },
    ],
  });
}

export async function sendDmRest(
  botToken: string,
  userId: string,
  payload: Record<string, unknown>,
  attachments?: Array<{ filename: string; mimeType: string; bytes: Uint8Array }>,
): Promise<{ sent: boolean; messageId: string | null; error: string | null }> {
  const dmRes = await discordRest<{ id: string }>(botToken, '/users/@me/channels', {
    method: 'POST',
    body: JSON.stringify({ recipient_id: userId }),
  });

  if (!dmRes.ok || !dmRes.data?.id) {
    return {
      sent: false,
      messageId: null,
      error: dmRes.errorText || 'Não foi possível abrir DM com o usuário.',
    };
  }

  const dmChannelId = dmRes.data.id;
  if (attachments && attachments.length > 0) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify(payload));
    attachments.forEach((att, idx) => {
      const slice = att.bytes.buffer.slice(
        att.bytes.byteOffset,
        att.bytes.byteOffset + att.bytes.byteLength,
      ) as ArrayBuffer;
      form.append(
        `files[${idx}]`,
        new Blob([slice], { type: att.mimeType || 'application/octet-stream' }),
        att.filename,
      );
    });
    const msgRes = await discordRest<{ id: string }>(
      botToken,
      `/channels/${dmChannelId}/messages`,
      {
        method: 'POST',
        body: form,
      },
    );
    return {
      sent: msgRes.ok,
      messageId: msgRes.data?.id ?? null,
      error: msgRes.ok ? null : msgRes.errorText || 'Falha ao enviar DM.',
    };
  }

  const msgRes = await sendChannelMessageRest(botToken, dmChannelId, payload);
  return {
    sent: msgRes.ok,
    messageId: msgRes.data?.id ?? null,
    error: msgRes.ok ? null : msgRes.errorText || 'Falha ao enviar DM.',
  };
}

export async function publishAccessPanelRest(
  botToken: string,
  guildId: string,
  channelId: string,
  publicSiteUrl?: string,
): Promise<{ ok: boolean; error?: string; emojisCount?: number }> {
  if (!botToken) {
    return { ok: false, error: 'Bot Token não configurado.' };
  }
  if (!guildId) {
    return { ok: false, error: 'Selecione o servidor principal antes de publicar o painel.' };
  }

  const emojis = await ensureGuildCustomEmojisRest(botToken, guildId);
  const emojisCount = [emojis.caderno, emojis.botao, emojis.vip, emojis.selo].filter(Boolean).length;

  const caderno = fmtEmoji(emojis.caderno, '•');
  const selo = fmtEmoji(emojis.selo, '•');
  const vip = fmtEmoji(emojis.vip, '•');
  const botao = fmtEmoji(emojis.botao, '•');

  const siteLine = publicSiteUrl ? `\n\n${botao} **Site:** ${publicSiteUrl}` : '';

  const embed = {
    color: 0x2b2d31,
    title: 's4Tan — Pedir Acesso ao Servidor',
    description:
      `${caderno} **Como funciona o acesso**\n` +
      `Clique no botão abaixo para abrir um **ticket privado**, escolher seu tipo de membro e gerar seu código de entrada.${siteLine}\n\n` +
      `${selo} **Membro Normal**\n` +
      `• Envio de **1 BW + 4 plaquinhas** (\`dog Satan\`, \`zenith s4Tan\`, \`nd s4Tan\`, \`lilith s4Tan\`).\n\n` +
      `${vip} **Membro VIP**\n` +
      `• Envio de **2 BW corte + 4 plaquinhas**.\n` +
      `• **Acesso diferenciado:** não é banido nunca (mesmo que faça qualquer coisa) e, ao ganhar confiança, pode se tornar **Subdono, Administrador ou Moderador** com permissões especiais.`,
    footer: { text: 's4Tan login • Sistema automático de tickets' },
    timestamp: new Date().toISOString(),
  };

  const button: Record<string, unknown> = {
    type: 2,
    custom_id: 's4tan_open_ticket',
    label: 'Pedir Acesso',
    style: 4, // Danger
  };
  if (emojis.botao) {
    button.emoji = { id: emojis.botao.id, name: emojis.botao.name };
  }

  const sent = await sendChannelMessageRest(botToken, channelId, {
    embeds: [embed],
    components: [{ type: 1, components: [button] }],
  });

  if (!sent.ok) {
    return { ok: false, error: sent.errorText || 'Falha ao enviar painel no canal.' };
  }

  return { ok: true, emojisCount };
}

export async function resolveInviteChannelRest(
  botToken: string,
  guildId: string,
): Promise<string | null> {
  const [guildRes, channelsRes] = await Promise.all([
    discordRest<RawGuild>(botToken, `/guilds/${guildId}`),
    discordRest<RawDiscordChannel[]>(botToken, `/guilds/${guildId}/channels`),
  ]);

  const textChannels = (channelsRes.data || []).filter((c) => c.type === 0);
  const sysId = guildRes.data?.system_channel_id;
  if (sysId && textChannels.some((c) => c.id === sysId)) {
    return sysId;
  }
  return textChannels[0]?.id || null;
}

export async function createSingleUseInviteRest(
  botToken: string,
  channelId: string,
  reason: string,
): Promise<{ ok: boolean; code?: string; url?: string; error?: string }> {
  const res = await discordRest<{ code: string }>(botToken, `/channels/${channelId}/invites`, {
    method: 'POST',
    headers: { 'X-Audit-Log-Reason': encodeURIComponent(reason) },
    body: JSON.stringify({
      max_uses: 1,
      max_age: 900,
      unique: true,
    }),
  });
  if (!res.ok || !res.data?.code) {
    return { ok: false, error: res.errorText || 'Erro ao criar convite único.' };
  }
  return {
    ok: true,
    code: res.data.code,
    url: `https://discord.gg/${res.data.code}`,
  };
}

export async function invalidateInviteAndCleanupDmRest(
  botToken: string,
  session: VerificationSession,
): Promise<void> {
  if (session.inviteCode) {
    await discordRest(botToken, `/invites/${encodeURIComponent(session.inviteCode)}`, {
      method: 'DELETE',
    });
  }

  if (session.discordUserId && (session.inviteMessageId || session.dmMessageId)) {
    const dmRes = await discordRest<{ id: string }>(botToken, '/users/@me/channels', {
      method: 'POST',
      body: JSON.stringify({ recipient_id: session.discordUserId }),
    });
    if (dmRes.ok && dmRes.data?.id) {
      const dmId = dmRes.data.id;
      if (session.inviteMessageId) {
        await discordRest(botToken, `/channels/${dmId}/messages/${session.inviteMessageId}`, {
          method: 'DELETE',
        });
      }
      if (session.dmMessageId) {
        await discordRest(botToken, `/channels/${dmId}/messages/${session.dmMessageId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            components: [
              {
                type: 1,
                components: [
                  {
                    type: 2,
                    custom_id: `s4tan_invalidated:${session.id}`,
                    label: 'Convite Invalidado',
                    style: 2,
                    disabled: true,
                  },
                ],
              },
            ],
          }),
        });
      }
    }
  }

  session.inviteUrl = null;
  session.inviteMessageId = null;
  session.inviteDeleted = true;
}

export async function banMemberRest(
  botToken: string,
  guildId: string,
  userId: string,
  reason: string,
): Promise<void> {
  await discordRest(botToken, `/guilds/${guildId}/bans/${userId}`, {
    method: 'PUT',
    headers: { 'X-Audit-Log-Reason': encodeURIComponent(reason) },
    body: JSON.stringify({ delete_message_seconds: 0 }),
  });
}

export interface RawInvite {
  code: string;
  uses?: number;
  max_uses?: number;
  inviter?: { id: string; username?: string; bot?: boolean } | null;
}

export async function fetchGuildInvitesRest(
  botToken: string,
  guildId: string,
): Promise<RawInvite[] | null> {
  const res = await discordRest<RawInvite[]>(botToken, `/guilds/${guildId}/invites`);
  if (!res.ok || !Array.isArray(res.data)) return null;
  return res.data;
}

export async function fetchGuildMembersRest(
  botToken: string,
  guildId: string,
): Promise<{ guild: RawGuild; members: RawGuildMember[] } | null> {
  const [guildRes, membersRes] = await Promise.all([
    discordRest<RawGuild>(botToken, `/guilds/${guildId}`),
    discordRest<RawGuildMember[]>(botToken, `/guilds/${guildId}/members?limit=1000`),
  ]);
  if (!guildRes.ok || !guildRes.data || !membersRes.ok || !Array.isArray(membersRes.data)) {
    return null;
  }
  return { guild: guildRes.data, members: membersRes.data };
}
