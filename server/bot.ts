import fs from 'node:fs';
import path from 'node:path';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  type Guild,
  type TextChannel,
} from 'discord.js';
import { ensureGuildCustomEmojis, formatCustomEmoji } from './emojis.ts';
import {
  type AccessTier,
  appendLog,
  createAccessKey,
  getDb,
  getEffectiveBotConfig,
  getProofSlotsForTier,
  saveDb,
  UPLOADS_DIR,
  type VerificationSession,
} from './store.ts';

export type BotRuntimeStatus = 'unconfigured' | 'connecting' | 'online' | 'error';

export interface BotStateSnapshot {
  status: BotRuntimeStatus;
  botTag: string | null;
  applicationId: string | null;
  guildName: string | null;
  guildId: string | null;
  lastError: string | null;
}

let activeClient: Client | null = null;
const inviteUsesCache = new Map<string, number>();

const botState: BotStateSnapshot = {
  status: 'unconfigured',
  botTag: null,
  applicationId: null,
  guildName: null,
  guildId: null,
  lastError: null,
};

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

export function getBotState(): BotStateSnapshot {
  return { ...botState };
}

function getTargetGuild(client: Client, configuredGuildId: string): Guild | null {
  if (!configuredGuildId) return null;
  return client.guilds.cache.get(configuredGuildId) ?? null;
}

export async function listGuildTextChannels(guildId: string): Promise<GuildChannelSummary[]> {
  if (!activeClient || botState.status !== 'online' || !guildId) {
    return [];
  }
  const guild =
    activeClient.guilds.cache.get(guildId) ||
    (await activeClient.guilds.fetch(guildId).catch(() => null));
  if (!guild) return [];

  const channels = await guild.channels.fetch().catch(() => guild.channels.cache);
  const textChannels: Array<GuildChannelSummary & { position: number }> = [];
  for (const ch of channels.values()) {
    if (ch && ch.type === ChannelType.GuildText) {
      textChannels.push({
        id: ch.id,
        name: ch.name,
        categoryName: ch.parent ? ch.parent.name : null,
        position: ch.rawPosition ?? 0,
      });
    }
  }
  return textChannels
    .sort((a, b) => a.position - b.position)
    .map(({ id, name, categoryName }) => ({ id, name, categoryName }));
}

export async function sendServerLog(params: {
  title: string;
  description: string;
  color?: number;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
}): Promise<void> {
  if (!activeClient || botState.status !== 'online') return;
  const cfg = getEffectiveBotConfig();
  if (!cfg.logChannelId) return;
  try {
    const ch = await activeClient.channels.fetch(cfg.logChannelId).catch(() => null);
    if (!ch || !ch.isTextBased() || !('send' in ch)) return;
    const embed = new EmbedBuilder()
      .setColor(params.color ?? 0xdc2626)
      .setTitle(params.title)
      .setDescription(params.description)
      .setTimestamp();
    if (params.fields && params.fields.length > 0) {
      embed.addFields(params.fields);
    }
    await ch.send({ embeds: [embed] });
  } catch {
    // Ignore log channel delivery errors
  }
}

export async function publishAccessPanel(
  channelId: string,
  publicSiteUrl?: string,
): Promise<{ ok: boolean; error?: string; emojisCount?: number }> {
  if (!activeClient || botState.status !== 'online') {
    return { ok: false, error: 'O bot precisa estar online para publicar o painel.' };
  }
  const cfg = getEffectiveBotConfig();
  const guild = getTargetGuild(activeClient, cfg.guildId);
  if (!guild) {
    return { ok: false, error: 'Selecione o servidor principal antes de publicar o painel.' };
  }

  const ch = await guild.channels.fetch(channelId).catch(() => null);
  if (!ch || ch.type !== ChannelType.GuildText) {
    return { ok: false, error: 'Canal de texto não encontrado no servidor.' };
  }

  const emojis = await ensureGuildCustomEmojis(guild);
  const emojisCount = [emojis.caderno, emojis.botao, emojis.vip, emojis.selo].filter(Boolean).length;

  const caderno = formatCustomEmoji(emojis.caderno, '•');
  const selo = formatCustomEmoji(emojis.selo, '•');
  const vip = formatCustomEmoji(emojis.vip, '•');
  const botao = formatCustomEmoji(emojis.botao, '•');

  const siteLine = publicSiteUrl
    ? `\n\n${botao} **Site:** ${publicSiteUrl}`
    : '';

  const embed = new EmbedBuilder()
    .setColor(0xdc2626)
    .setTitle('s4Tan — Pedir Acesso ao Servidor')
    .setDescription(
      `${caderno} **Como funciona o acesso**\n` +
        `Clique no botão abaixo para abrir um **ticket privado**, escolher seu tipo de membro e gerar seu código de entrada.${siteLine}\n\n` +
        `${selo} **Membro Normal**\n` +
        `• Envio de **1 BW + 4 plaquinhas** (\`dog Satan\`, \`zenith s4Tan\`, \`nd s4Tan\`, \`lilith s4Tan\`).\n\n` +
        `${vip} **Membro VIP**\n` +
        `• Envio de **2 BW corte + 4 plaquinhas**.\n` +
        `• **Acesso diferenciado:** não é banido nunca (mesmo que faça qualquer coisa) e, ao ganhar confiança, pode se tornar **Subdono, Administrador ou Moderador** com permissões especiais.`,
    )
    .setFooter({ text: 's4Tan login • Sistema automático de tickets' })
    .setTimestamp();

  const btn = new ButtonBuilder()
    .setCustomId('s4tan_open_ticket')
    .setLabel('Pedir Acesso')
    .setStyle(ButtonStyle.Danger);
  if (emojis.botao) {
    btn.setEmoji(emojis.botao.id);
  }

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(btn);
  await ch.send({ embeds: [embed], components: [row] });

  appendLog(
    'bot_status',
    `Painel estilizado de Pedir Acesso publicado em #${ch.name} (${emojisCount} emojis personalizados carregados).`,
    'Admin',
  );
  return { ok: true, emojisCount };
}

export async function listBotGuilds(): Promise<BotGuildSummary[]> {
  if (!activeClient || botState.status !== 'online') {
    return [];
  }
  const byId = new Map<string, BotGuildSummary>();
  for (const g of activeClient.guilds.cache.values()) {
    byId.set(g.id, {
      id: g.id,
      name: g.name,
      iconUrl: g.iconURL({ size: 128 }),
      memberCount: g.memberCount ?? 0,
    });
  }
  const fetched = await activeClient.guilds.fetch().catch(() => null);
  if (fetched) {
    for (const partial of fetched.values()) {
      if (byId.has(partial.id)) continue;
      const full = await partial.fetch().catch(() => null);
      if (full) {
        byId.set(full.id, {
          id: full.id,
          name: full.name,
          iconUrl: full.iconURL({ size: 128 }),
          memberCount: full.memberCount ?? 0,
        });
      } else {
        byId.set(partial.id, {
          id: partial.id,
          name: partial.name,
          iconUrl: partial.iconURL({ size: 128 }),
          memberCount: 0,
        });
      }
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listGuildAdmins(guildId: string): Promise<GuildAdminSummary[]> {
  if (!activeClient || botState.status !== 'online' || !guildId) {
    return [];
  }
  const guild =
    activeClient.guilds.cache.get(guildId) ||
    (await activeClient.guilds.fetch(guildId).catch(() => null));
  if (!guild) return [];

  const members = await guild.members.fetch().catch(() => guild.members.cache);
  return Array.from(members.values())
    .filter((m) => !m.user.bot && m.permissions.has(PermissionFlagsBits.Administrator))
    .map((m) => ({
      id: m.user.id,
      username: m.user.username,
      displayName: m.displayName,
      avatarUrl: m.user.displayAvatarURL({ size: 128 }),
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export async function applySelectedGuild(guildId: string): Promise<BotStateSnapshot> {
  if (!activeClient || botState.status !== 'online') {
    return getBotState();
  }
  const guild =
    activeClient.guilds.cache.get(guildId) ||
    (await activeClient.guilds.fetch(guildId).catch(() => null));
  if (!guild) {
    return getBotState();
  }

  botState.guildId = guild.id;
  botState.guildName = guild.name;
  await syncGuildInvites(guild);
  await guild.members.fetch().catch(() => null);

  const cfg = getEffectiveBotConfig();
  const appId = cfg.clientId || activeClient.application?.id || activeClient.user?.id || '';
  if (appId && cfg.botToken) {
    await registerSlashCommands(cfg.botToken, appId, guild.id).catch(() => null);
  }
  appendLog('bot_status', `Servidor principal selecionado: ${guild.name} (${guild.id}).`, 'Admin');
  return getBotState();
}

async function resolveInviteChannel(guild: Guild): Promise<TextChannel | null> {
  if (
    guild.systemChannel &&
    guild.systemChannel.type === ChannelType.GuildText
  ) {
    const me = guild.members.me;
    if (
      !me ||
      guild.systemChannel.permissionsFor(me).has(PermissionFlagsBits.CreateInstantInvite)
    ) {
      return guild.systemChannel;
    }
  }
  const channels = await guild.channels.fetch().catch(() => null);
  if (!channels) return null;
  const me = guild.members.me;
  for (const ch of channels.values()) {
    if (
      ch &&
      ch.type === ChannelType.GuildText &&
      (!me || ch.permissionsFor(me).has(PermissionFlagsBits.CreateInstantInvite))
    ) {
      return ch;
    }
  }
  return null;
}

async function invalidateInviteAndCleanupDm(
  client: Client,
  guild: Guild | null,
  session: VerificationSession,
  reason: string,
): Promise<void> {
  if (session.inviteCode) {
    const code = session.inviteCode;
    if (guild) {
      const invites = await guild.invites.fetch().catch(() => null);
      const existing = invites?.get(code);
      if (existing) {
        await existing.delete(reason).catch(() => null);
      }
    }
    // Guarantee permanent invalidation via Discord REST API
    await client.rest.delete(Routes.invite(code)).catch(() => null);
    inviteUsesCache.delete(code);
  }

  if (session.discordUserId) {
    try {
      const user = await client.users.fetch(session.discordUserId);
      const dm = await user.createDM();
      if (session.inviteMessageId) {
        await dm.messages.delete(session.inviteMessageId).catch(() => null);
      }
      if (session.dmMessageId) {
        const disabledRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`s4tan_invalidated:${session.id}`)
            .setLabel('Convite Invalidado')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
        );
        const dmCard = await dm.messages.fetch(session.dmMessageId).catch(() => null);
        if (dmCard) {
          await dmCard.edit({ components: [disabledRow] }).catch(() => null);
        }
      }
    } catch {
      // Ignore DM cleanup failures if user closed DMs
    }
  }

  session.inviteUrl = null;
  session.inviteMessageId = null;
  session.inviteDeleted = true;
}

async function syncGuildInvites(guild: Guild): Promise<void> {
  const invites = await guild.invites.fetch().catch(() => null);
  if (!invites) return;
  for (const inv of invites.values()) {
    inviteUsesCache.set(inv.code, inv.uses ?? 0);
  }
}

async function registerSlashCommands(
  botToken: string,
  clientId: string,
  guildId: string,
): Promise<void> {
  if (!clientId) return;
  const commands = [
    new SlashCommandBuilder()
      .setName('gerar-key')
      .setDescription('Gera uma chave de acesso s4Tan para enviar ao candidato.')
      .addStringOption((opt) =>
        opt
          .setName('tipo')
          .setDescription('Tipo de membro (Normal ou VIP)')
          .setRequired(false)
          .addChoices(
            { name: 'Membro Normal (1 BW + 4 plaquinhas)', value: 'normal' },
            { name: 'Membro VIP (2 BW corte + 4 plaquinhas)', value: 'vip' },
          ),
      )
      .addStringOption((opt) =>
        opt
          .setName('observacao')
          .setDescription('Identificação opcional do candidato')
          .setRequired(false),
      ),
    new SlashCommandBuilder()
      .setName('status-s4tan')
      .setDescription('Mostra o resumo das sessões de verificação s4Tan.')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  ].map((cmd) => cmd.toJSON());

  const rest = new REST({ version: '10' }).setToken(botToken);
  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
      body: commands,
    });
  } else {
    await rest.put(Routes.applicationCommands(clientId), { body: commands });
  }
}

async function banUsersForLeak(
  guild: Guild,
  userIds: string[],
  session: VerificationSession,
  reason: string,
): Promise<void> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  for (const uid of uniqueIds) {
    await guild.members.ban(uid, { reason }).catch(() => null);
  }
  const db = getDb();
  const target = db.sessions.find((s) => s.id === session.id);
  if (target) {
    target.status = 'banned';
    target.banReason = reason;
    target.inviteDeleted = true;
    target.updatedAt = new Date().toISOString();
    saveDb(db);
  }
  appendLog(
    'anti_leak_ban',
    `ANTI-LEAK ACIONADO (${session.keyCode}): ${uniqueIds.length} conta(s) banida(s) (${uniqueIds.join(', ')}). Motivo: ${reason}`,
    'Sistema Anti-Leak',
    session.id,
  );
}

export async function startOrRestartBot(): Promise<BotStateSnapshot> {
  if (activeClient) {
    try {
      await activeClient.destroy();
    } catch {
      // Ignore cleanup errors
    }
    activeClient = null;
  }
  inviteUsesCache.clear();

  const cfg = getEffectiveBotConfig();
  if (!cfg.botToken) {
    botState.status = 'unconfigured';
    botState.botTag = null;
    botState.applicationId = null;
    botState.guildName = null;
    botState.guildId = null;
    botState.lastError = null;
    return getBotState();
  }

  botState.status = 'connecting';
  botState.lastError = null;

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildInvites,
      GatewayIntentBits.DirectMessages,
    ],
  });

  activeClient = client;

  client.once(Events.ClientReady, async (readyClient) => {
    await readyClient.application?.fetch().catch(() => null);
    const guild = getTargetGuild(readyClient, cfg.guildId);
    botState.status = 'online';
    botState.botTag = readyClient.user.tag;
    botState.applicationId = readyClient.application?.id || readyClient.user.id;
    botState.guildName = guild ? guild.name : null;
    botState.guildId = guild ? guild.id : null;
    botState.lastError = null;

    if (guild) {
      await syncGuildInvites(guild);
      await guild.members.fetch().catch(() => null);
    }

    const appId = cfg.clientId || readyClient.application?.id || readyClient.user.id;
    try {
      await registerSlashCommands(cfg.botToken, appId, guild?.id || cfg.guildId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao registrar comandos slash.';
      appendLog('bot_status', `Aviso ao registrar comandos slash: ${msg}`, 'Bot');
    }

    appendLog(
      'bot_status',
      `Bot conectado como ${readyClient.user.tag}${guild ? ` no servidor ${guild.name}` : ' (aguardando seleção do servidor no painel)'}.`,
      'Bot',
    );
  });

  client.on(Events.GuildCreate, async (guild) => {
    const currentCfg = getEffectiveBotConfig();
    if (currentCfg.guildId && guild.id === currentCfg.guildId) {
      botState.guildName = guild.name;
      botState.guildId = guild.id;
    }
    await syncGuildInvites(guild);
    await guild.members.fetch().catch(() => null);
    const appId = currentCfg.clientId || client.application?.id || client.user?.id || '';
    if (appId) {
      await registerSlashCommands(currentCfg.botToken, appId, guild.id).catch(() => null);
    }
    appendLog('bot_status', `Bot adicionado ao servidor ${guild.name} (${guild.id}).`, 'Bot');
  });

  client.on(Events.GuildDelete, (guild) => {
    if (botState.guildId === guild.id) {
      botState.guildName = null;
      botState.guildId = null;
    }
  });

  client.on(Events.InviteCreate, async (invite) => {
    const currentCfg = getEffectiveBotConfig();
    if (!currentCfg.guildId || !invite.guild || invite.guild.id !== currentCfg.guildId) {
      inviteUsesCache.set(invite.code, invite.uses ?? 0);
      return;
    }

    if (invite.inviter && client.user && invite.inviter.id === client.user.id) {
      inviteUsesCache.set(invite.code, invite.uses ?? 0);
      return;
    }

    if (invite.inviter) {
      const fullGuild =
        client.guilds.cache.get(invite.guild.id) ||
        (await client.guilds.fetch(invite.guild.id).catch(() => null));
      if (fullGuild) {
        const member = await fullGuild.members.fetch(invite.inviter.id).catch(() => null);
        const isAdmin = Boolean(
          member &&
            (member.id === fullGuild.ownerId ||
              member.permissions.has(PermissionFlagsBits.Administrator)),
        );
        if (member && !isAdmin) {
          await invite
            .delete('s4Tan: apenas administradores podem criar links de convite')
            .catch(() => null);
          await client.rest.delete(Routes.invite(invite.code)).catch(() => null);
          inviteUsesCache.delete(invite.code);

          await invite.inviter
            .send({
              content: `**Aviso de Segurança — ${fullGuild.name}**\n\nSeu link de convite (\`${invite.code}\`) foi excluído automaticamente porque **apenas Administradores** têm permissão para criar links de convite neste servidor.`,
            })
            .catch(() => null);

          appendLog(
            'invite_deleted',
            `Convite ${invite.code} criado por não-administrador (${invite.inviter.tag}) foi excluído automaticamente e aviso enviado na DM.`,
            invite.inviter.tag,
          );
          return;
        }
      }
    }

    inviteUsesCache.set(invite.code, invite.uses ?? 0);
  });

  client.on(Events.InviteDelete, (invite) => {
    inviteUsesCache.delete(invite.code);
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    const currentCfg = getEffectiveBotConfig();
    if (currentCfg.guildId && member.guild.id !== currentCfg.guildId) return;

    const db = getDb();
    const freshInvites = await member.guild.invites.fetch().catch(() => null);
    if (!freshInvites) return;

    let matchedCode: string | null = null;

    // 1. Check any invite whose uses incremented
    for (const inv of freshInvites.values()) {
      const prevUses = inviteUsesCache.get(inv.code) ?? 0;
      const currentUses = inv.uses ?? 0;
      if (currentUses > prevUses) {
        matchedCode = inv.code;
        inviteUsesCache.set(inv.code, currentUses);
        break;
      }
    }

    // 2. If a maxUses=1 invite was auto-consumed & removed by Discord immediately on join,
    // detect which active session invite vanished from freshInvites
    if (!matchedCode) {
      const activeIssued = db.sessions.filter(
        (s) =>
          (s.status === 'link_issued' || s.status === 'entered') &&
          Boolean(s.inviteCode) &&
          !s.inviteDeleted,
      );
      for (const s of activeIssued) {
        if (s.inviteCode && !freshInvites.has(s.inviteCode)) {
          matchedCode = s.inviteCode;
          break;
        }
      }
    }

    // Update cache with remaining invites
    for (const inv of freshInvites.values()) {
      inviteUsesCache.set(inv.code, inv.uses ?? 0);
    }

    if (!matchedCode) return;

    const session = db.sessions.find((s) => s.inviteCode === matchedCode);
    if (!session) return;

    if (!session.joinedUserIds.includes(member.id)) {
      session.joinedUserIds.push(member.id);
    }
    session.updatedAt = new Date().toISOString();

    // Permanently invalidate invite on Discord AND delete the DM message containing the link
    await invalidateInviteAndCleanupDm(
      client,
      member.guild,
      session,
      's4Tan: convite invalidado e excluído após entrada',
    );
    saveDb(db);
    appendLog(
      'invite_deleted',
      `Convite ${matchedCode} invalidado no servidor e apagado da DM após entrada de ${member.user.tag}.`,
      'Bot',
      session.id,
    );

    // Anti-leak enforcement:
    // VIP members have full ban immunity; normal accounts are banned if leaked or shared.
    const isVip = session.tier === 'vip';
    const isWrongAccount =
      Boolean(session.discordUserId) && member.id !== session.discordUserId;
    const isMultiJoin = session.joinedUserIds.length > 1;

    if ((isWrongAccount || isMultiJoin) && !isVip) {
      const toBan = [
        ...session.joinedUserIds,
        ...(session.discordUserId ? [session.discordUserId] : []),
      ];
      const reason = isMultiJoin
        ? 's4Tan Anti-Leak: mais de uma pessoa entrou pelo mesmo link.'
        : 's4Tan Anti-Leak: link único utilizado por outra conta Discord.';
      await banUsersForLeak(member.guild, toBan, session, reason);
      void sendServerLog({
        title: 'Anti-Leak Acionado',
        color: 0x991b1b,
        description: `Contas banidas por vazamento do convite \`${matchedCode}\` (${session.keyCode}).`,
      });
      return;
    }

    session.status = 'entered';
    session.updatedAt = new Date().toISOString();
    saveDb(db);
    appendLog(
      'member_entered',
      `${member.user.tag} (${member.id}) entrou no servidor usando ${matchedCode}${isVip ? ' [VIP]' : ''}.`,
      member.user.tag,
      session.id,
    );
    void sendServerLog({
      title: isVip ? 'Membro VIP Entrou no Servidor' : 'Membro Entrou no Servidor',
      color: 0x10b981,
      description: `<@${member.id}> (**${member.user.tag}**) entrou usando o código \`${session.keyCode}\`. O convite \`${matchedCode}\` foi excluído.`,
    });
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) {
        const currentCfg = getEffectiveBotConfig();
        if (interaction.commandName === 'gerar-key') {
          if (
            currentCfg.keyChannelId &&
            interaction.channelId !== currentCfg.keyChannelId &&
            !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
          ) {
            await interaction.reply({
              content: `Este comando só pode ser usado no canal configurado: <#${currentCfg.keyChannelId}>.`,
              ephemeral: true,
            });
            return;
          }

          const tierOpt = interaction.options.getString('tipo');
          const tier: AccessTier = tierOpt === 'vip' ? 'vip' : 'normal';
          const note = interaction.options.getString('observacao') || '';
          const created = createAccessKey({
            source: 'discord_channel',
            tier,
            createdByDiscordId: interaction.user.id,
            createdByDiscordTag: interaction.user.username,
            note,
          });

          const embed = new EmbedBuilder()
            .setColor(0xdc2626)
            .setTitle(`Chave ${tier === 'vip' ? 'VIP' : 'Normal'} s4Tan Gerada`)
            .setDescription(
              `Envie esta chave para o candidato colar no site **s4Tan login**:\n\`\`\`\n${created.code}\n\`\`\``,
            )
            .addFields(
              {
                name: 'Tipo',
                value:
                  tier === 'vip'
                    ? 'Membro VIP (2 BW corte + 4 plaquinhas)'
                    : 'Membro Normal (1 BW + 4 plaquinhas)',
              },
              ...(note ? [{ name: 'Observação', value: note }] : []),
            )
            .setTimestamp();

          await interaction.reply({ embeds: [embed], ephemeral: true });
          void sendServerLog({
            title: 'Código Gerado (/gerar-key)',
            color: 0xf59e0b,
            description: `Código \`${created.code}\` (**${tier.toUpperCase()}**) gerado por <@${interaction.user.id}>.`,
          });
          return;
        }

        if (interaction.commandName === 'status-s4tan') {
          const db = getDb();
          const pending = db.sessions.filter((s) => s.status === 'pending_review').length;
          const approved = db.sessions.filter(
            (s) => s.status === 'approved' || s.status === 'dm_sent' || s.status === 'link_issued',
          ).length;
          const entered = db.sessions.filter((s) => s.status === 'entered').length;
          const banned = db.sessions.filter((s) => s.status === 'banned').length;

          await interaction.reply({
            content: `**s4Tan login — Resumo**\nAguardando revisão: **${pending}**\nAprovados/DM: **${approved}**\nEntraram: **${entered}**\nBanidos (Anti-Leak): **${banned}**`,
            ephemeral: true,
          });
          return;
        }
      }

      // Ticket Step 1: Open private ticket from styled Pedir Acesso panel
      if (interaction.isButton() && interaction.customId === 's4tan_open_ticket') {
        await interaction.deferReply({ ephemeral: true });
        const currentCfg = getEffectiveBotConfig();
        const guild = interaction.guild || getTargetGuild(client, currentCfg.guildId);
        if (!guild) {
          await interaction.editReply({ content: 'Servidor não configurado.' });
          return;
        }

        const db = getDb();
        const existingRec = db.ticketChannels.find((t) => t.userId === interaction.user.id);
        if (existingRec) {
          const existingCh = await guild.channels.fetch(existingRec.channelId).catch(() => null);
          if (existingCh) {
            await interaction.editReply({
              content: `Você já tem um ticket aberto em <#${existingCh.id}>.`,
            });
            return;
          }
          db.ticketChannels = db.ticketChannels.filter((t) => t.userId !== interaction.user.id);
          saveDb(db);
        }

        const parentId =
          interaction.channel && 'parentId' in interaction.channel
            ? interaction.channel.parentId
            : null;
        const safeName =
          interaction.user.username
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '')
            .slice(0, 14) || interaction.user.id.slice(-4);

        const ticketChannel = await guild.channels.create({
          name: `ticket-${safeName}`,
          type: ChannelType.GuildText,
          parent: parentId || undefined,
          topic: `s4tan_ticket:${interaction.user.id}`,
          permissionOverwrites: [
            {
              id: guild.roles.everyone.id,
              deny: [PermissionFlagsBits.ViewChannel],
            },
            {
              id: interaction.user.id,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ReadMessageHistory,
              ],
            },
            {
              id: client.user!.id,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ManageChannels,
                PermissionFlagsBits.EmbedLinks,
              ],
            },
          ],
        });

        db.ticketChannels.push({
          channelId: ticketChannel.id,
          userId: interaction.user.id,
          createdAt: new Date().toISOString(),
        });
        saveDb(db);

        const emojis = await ensureGuildCustomEmojis(guild);
        const selo = formatCustomEmoji(emojis.selo, '•');
        const vip = formatCustomEmoji(emojis.vip, '•');
        const caderno = formatCustomEmoji(emojis.caderno, '•');

        const embed = new EmbedBuilder()
          .setColor(0xdc2626)
          .setTitle('Qual tipo de membro você deseja?')
          .setDescription(
            `${caderno} Olá <@${interaction.user.id}>! Selecione abaixo uma das duas opções para gerar o seu código de acesso:\n\n` +
              `${selo} **Membro Normal**\n` +
              `• Precisa enviar **1 BW + 4 plaquinhas** (\`dog Satan\`, \`zenith s4Tan\`, \`nd s4Tan\`, \`lilith s4Tan\`).\n` +
              `• Acesso padrão ao servidor.\n\n` +
              `${vip} **Membro VIP**\n` +
              `• Precisa enviar **2 BW corte + 4 plaquinhas**.\n` +
              `• **Benefícios exclusivos:** nunca é banido em nenhuma situação e, se ganhar confiança, tem chance de virar **Subdono, Administrador ou Moderador** com permissões diferentes!`,
          )
          .setTimestamp();

        const normalBtn = new ButtonBuilder()
          .setCustomId(`s4tan_ticket_tier:normal:${interaction.user.id}`)
          .setLabel('Membro Normal (1 BW)')
          .setStyle(ButtonStyle.Secondary);
        if (emojis.selo) normalBtn.setEmoji(emojis.selo.id);

        const vipBtn = new ButtonBuilder()
          .setCustomId(`s4tan_ticket_tier:vip:${interaction.user.id}`)
          .setLabel('Membro VIP (2 BW Corte)')
          .setStyle(ButtonStyle.Danger);
        if (emojis.vip) vipBtn.setEmoji(emojis.vip.id);

        const closeBtn = new ButtonBuilder()
          .setCustomId(`s4tan_close_ticket:${interaction.user.id}`)
          .setLabel('Fechar Ticket')
          .setStyle(ButtonStyle.Secondary);

        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(normalBtn, vipBtn, closeBtn);
        await ticketChannel.send({
          content: `<@${interaction.user.id}>`,
          embeds: [embed],
          components: [row],
        });

        await interaction.editReply({
          content: `Ticket criado! Acesse <#${ticketChannel.id}> para escolher seu tipo de membro.`,
        });
        return;
      }

      // Ticket Step 2: User selects Normal or VIP -> generate code + send 2 messages + log
      if (interaction.isButton() && interaction.customId.startsWith('s4tan_ticket_tier:')) {
        const parts = interaction.customId.split(':');
        const tier: AccessTier = parts[1] === 'vip' ? 'vip' : 'normal';
        const ownerId = parts[2] || '';

        const isAdmin = Boolean(
          interaction.memberPermissions?.has(PermissionFlagsBits.Administrator),
        );
        if (ownerId && interaction.user.id !== ownerId && !isAdmin) {
          await interaction.reply({
            content: 'Apenas quem abriu este ticket pode selecionar o tipo de membro.',
            ephemeral: true,
          });
          return;
        }

        await interaction.deferReply({ ephemeral: true });

        const created = createAccessKey({
          source: 'discord_channel',
          tier,
          createdByDiscordId: interaction.user.id,
          createdByDiscordTag: interaction.user.username,
          note: `Ticket #${interaction.channelId}`,
        });

        const updatedRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`s4tan_ticket_done:${created.code}`)
            .setLabel(tier === 'vip' ? 'VIP Selecionado' : 'Normal Selecionado')
            .setStyle(ButtonStyle.Success)
            .setDisabled(true),
          new ButtonBuilder()
            .setCustomId(`s4tan_close_ticket:${ownerId || interaction.user.id}`)
            .setLabel('Fechar Ticket')
            .setStyle(ButtonStyle.Secondary),
        );
        await interaction.message.edit({ components: [updatedRow] }).catch(() => null);

        const currentCfg = getEffectiveBotConfig();
        const rawSiteUrl = (
          currentCfg.publicSiteUrl ||
          process.env.APP_URL ||
          process.env.RENDER_EXTERNAL_URL ||
          ''
        ).trim();
        const validSiteUrl =
          rawSiteUrl && !rawSiteUrl.includes('MY_APP_URL') && rawSiteUrl.startsWith('http')
            ? rawSiteUrl.replace(/\/+$/, '')
            : '';

        const tierInfo =
          tier === 'vip'
            ? '**Membro VIP** (envie **2 BW corte** + **4 plaquinhas** no site; acesso imune a banimento e elegível para Subdono/Admin/Moderador)'
            : '**Membro Normal** (envie **1 BW** + **4 plaquinhas** no site)';

        if (interaction.channel && 'send' in interaction.channel) {
          // Message 1: normal explanation message
          await interaction.channel.send({
            content:
              `Seu código de acesso foi gerado como ${tierInfo}.\n\n` +
              `Copie o código da mensagem logo abaixo e cole no site${validSiteUrl ? ` (${validSiteUrl})` : ''} — o site já vai identificar automaticamente o seu tipo de membro!`,
          });
          // Message 2: ONLY the code, with nothing else
          await interaction.channel.send({
            content: created.code,
          });
        }

        void sendServerLog({
          title: 'Código de Acesso Gerado (Ticket)',
          color: tier === 'vip' ? 0xf59e0b : 0x3b82f6,
          description: `<@${interaction.user.id}> (**${interaction.user.username}**) gerou um código pelo ticket <#${interaction.channelId}>.`,
          fields: [
            { name: 'Código', value: `\`${created.code}\``, inline: true },
            { name: 'Tipo', value: tier === 'vip' ? 'Membro VIP (2 BW Corte)' : 'Membro Normal (1 BW)', inline: true },
          ],
        });

        await interaction.editReply({
          content: `Código \`${created.code}\` gerado abaixo!`,
        });
        return;
      }

      // Close Ticket button
      if (interaction.isButton() && interaction.customId.startsWith('s4tan_close_ticket:')) {
        const ownerId = interaction.customId.slice('s4tan_close_ticket:'.length);
        const isAdmin = Boolean(
          interaction.memberPermissions?.has(PermissionFlagsBits.Administrator),
        );
        if (ownerId && interaction.user.id !== ownerId && !isAdmin) {
          await interaction.reply({
            content: 'Você não tem permissão para fechar este ticket.',
            ephemeral: true,
          });
          return;
        }

        const db = getDb();
        db.ticketChannels = db.ticketChannels.filter((t) => t.channelId !== interaction.channelId);
        saveDb(db);

        await interaction.reply({ content: 'Fechando ticket...', ephemeral: true });
        if (interaction.channel && 'delete' in interaction.channel) {
          await interaction.channel.delete('Ticket encerrado').catch(() => null);
        }
        return;
      }

      if (interaction.isButton() && interaction.customId.startsWith('s4tan_claim:')) {
        const sessionId = interaction.customId.slice('s4tan_claim:'.length);
        const db = getDb();
        const session = db.sessions.find((s) => s.id === sessionId);

        if (!session) {
          await interaction.reply({
            content: 'Sessão não encontrada ou expirada.',
            ephemeral: true,
          });
          return;
        }

        if (session.discordUserId && interaction.user.id !== session.discordUserId) {
          await interaction.reply({
            content: 'Este botão pertence a outra conta do Discord.',
            ephemeral: true,
          });
          return;
        }

        if (session.status === 'banned' || session.status === 'rejected') {
          await interaction.reply({
            content: 'Esta sessão foi bloqueada ou rejeitada pela administração.',
            ephemeral: true,
          });
          return;
        }

        if (session.status === 'entered') {
          await interaction.reply({
            content: 'Você já utilizou este acesso para entrar no servidor.',
            ephemeral: true,
          });
          return;
        }

        if (session.status === 'link_issued' && session.inviteUrl && !session.inviteDeleted) {
          await interaction.reply({
            content: `Seu convite único já foi gerado:\n${session.inviteUrl}\n\nAviso: Assim que entrar, o link é excluído. Se mais de uma pessoa entrar por ele, todos são banidos.`,
            ephemeral: true,
          });
          return;
        }

        const currentCfg = getEffectiveBotConfig();
        const guild = getTargetGuild(client, currentCfg.guildId);
        if (!guild) {
          await interaction.reply({
            content: 'Servidor Discord de destino não encontrado na configuração do bot.',
            ephemeral: true,
          });
          return;
        }

        const inviteChannel = await resolveInviteChannel(guild);
        if (!inviteChannel) {
          await interaction.reply({
            content: 'Não há canal com permissão para gerar convite no servidor.',
            ephemeral: true,
          });
          return;
        }

        const invite = await inviteChannel.createInvite({
          maxUses: 1,
          maxAge: 900,
          unique: true,
          reason: `s4Tan login: convite único gerado na hora para ${interaction.user.tag} (${interaction.user.id})`,
        });

        inviteUsesCache.set(invite.code, 0);

        const inviteMsg = await interaction.user.send({
          content: `**Seu link de entrada único (expira em 15 min):**\n${invite.url}\n\n**Regra de segurança:** Ao entrar, este convite é apagado e invalidado automaticamente. Se outra conta ou mais de uma pessoa entrar por ele, todos serão banidos.`,
        });

        session.inviteCode = invite.code;
        session.inviteUrl = invite.url;
        session.inviteMessageId = inviteMsg.id;
        session.inviteDeleted = false;
        session.status = 'link_issued';
        session.updatedAt = new Date().toISOString();
        saveDb(db);

        appendLog(
          'link_claimed',
          `Botão "Pegar Link" acionado por ${interaction.user.tag}. Convite único ${invite.code} gerado na hora.`,
          interaction.user.tag,
          session.id,
        );

        const disabledRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`s4tan_claimed:${session.id}`)
            .setLabel('Link Gerado')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
        );

        await interaction.message.edit({ components: [disabledRow] }).catch(() => null);
        await interaction.deferUpdate();
        return;
      }

      if (
        interaction.isButton() &&
        (interaction.customId.startsWith('s4tan_admin_approve:') ||
          interaction.customId.startsWith('s4tan_admin_reject:'))
      ) {
        const isApprove = interaction.customId.startsWith('s4tan_admin_approve:');
        const sessionId = interaction.customId.slice(
          isApprove ? 's4tan_admin_approve:'.length : 's4tan_admin_reject:'.length,
        );

        await interaction.deferReply({ ephemeral: true });

        const currentCfg = getEffectiveBotConfig();
        const guild = getTargetGuild(client, currentCfg.guildId);
        if (!guild) {
          await interaction.editReply({
            content: 'Servidor principal ainda não configurado no painel administrativo.',
          });
          return;
        }

        const adminMember = await guild.members.fetch(interaction.user.id).catch(() => null);
        const hasAdminPerm = Boolean(
          adminMember &&
            (adminMember.id === guild.ownerId ||
              adminMember.permissions.has(PermissionFlagsBits.Administrator)),
        );
        if (!hasAdminPerm) {
          await interaction.editReply({
            content: 'Você não possui permissão de Administrador no servidor configurado.',
          });
          return;
        }

        const db = getDb();
        const session = db.sessions.find((s) => s.id === sessionId);
        if (!session) {
          await interaction.editReply({ content: 'Sessão não encontrada.' });
          return;
        }

        if (session.status !== 'pending_review' && session.status !== 'awaiting_discord') {
          const alreadyRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`s4tan_admin_done:${session.id}`)
              .setLabel(`Já analisado (${session.status})`)
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(true),
          );
          await interaction.message.edit({ components: [alreadyRow] }).catch(() => null);
          await interaction.editReply({
            content: `Esta solicitação já foi decidida anteriormente (status atual: ${session.status}).`,
          });
          return;
        }

        if (isApprove) {
          if (!session.discordUserId) {
            await interaction.editReply({
              content: 'O candidato ainda não conectou a conta do Discord.',
            });
            return;
          }

          session.status = 'approved';
          session.rejectReason = null;
          session.updatedAt = new Date().toISOString();
          saveDb(db);

          appendLog(
            'approved',
            `Sessão ${session.keyCode} (${session.discordUsername || session.discordUserId}) aprovada via DM por ${interaction.user.tag}.`,
            interaction.user.tag,
            session.id,
          );

          const doneRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`s4tan_admin_done:${session.id}`)
              .setLabel(`Aprovado por ${interaction.user.username}`)
              .setStyle(ButtonStyle.Success)
              .setDisabled(true),
          );
          await interaction.message.edit({ components: [doneRow] }).catch(() => null);

          const dmResult = await sendApprovalDm(session.id);
          void sendServerLog({
            title: 'Código Aceito e Aprovado',
            color: 0x10b981,
            description: `A solicitação do código \`${session.keyCode}\` foi **aceita** por <@${interaction.user.id}> (**${interaction.user.username}**).`,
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
          await interaction.editReply({
            content: dmResult.sent
              ? `Aprovado! DM com botão "Pegar Link" enviada para ${session.discordUsername || session.discordUserId}.`
              : `Aprovado, mas não foi possível enviar DM ao candidato: ${dmResult.error}`,
          });
        } else {
          session.status = 'rejected';
          session.rejectReason = `Recusado via Discord por ${interaction.user.username}`;
          session.updatedAt = new Date().toISOString();
          saveDb(db);

          appendLog(
            'rejected',
            `Sessão ${session.keyCode} recusada via DM por ${interaction.user.tag}.`,
            interaction.user.tag,
            session.id,
          );

          const doneRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`s4tan_admin_done:${session.id}`)
              .setLabel(`Rejeitado por ${interaction.user.username}`)
              .setStyle(ButtonStyle.Danger)
              .setDisabled(true),
          );
          await interaction.message.edit({ components: [doneRow] }).catch(() => null);

          void sendServerLog({
            title: 'Solicitação Rejeitada',
            color: 0xef4444,
            description: `O pedido do código \`${session.keyCode}\` foi rejeitado por <@${interaction.user.id}> (**${interaction.user.username}**).`,
          });

          await interaction.editReply({
            content: `Solicitação ${session.keyCode} rejeitada.`,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro interno no bot';
      appendLog('bot_status', `Erro em interação Discord: ${msg}`, 'Bot');
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: 'Erro ao processar solicitação.', ephemeral: true }).catch(() => null);
      }
    }
  });

  try {
    await client.login(cfg.botToken);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Token do bot inválido ou falha de conexão.';
    botState.status = 'error';
    botState.lastError = msg;
    appendLog('bot_status', `Falha ao conectar bot: ${msg}`, 'Bot');
  }

  return getBotState();
}

export async function sendApprovalDm(
  sessionId: string,
): Promise<{ sent: boolean; error: string | null }> {
  const db = getDb();
  const session = db.sessions.find((s) => s.id === sessionId);
  if (!session) {
    return { sent: false, error: 'Sessão não encontrada.' };
  }
  if (!session.discordUserId) {
    return { sent: false, error: 'Usuário ainda não conectou a conta do Discord.' };
  }
  if (!activeClient || botState.status !== 'online') {
    const errMsg = 'Bot do Discord não está online no momento. Aprovação salva, envie a DM após conectar o bot.';
    session.dmError = errMsg;
    saveDb(db);
    return { sent: false, error: errMsg };
  }

  try {
    const user = await activeClient.users.fetch(session.discordUserId);
    const proofSummary =
      session.tier === 'vip' ? '2 BW corte + 4 plaquinhas' : '1 BW + 4 plaquinhas';
    const embed = new EmbedBuilder()
      .setColor(0xdc2626)
      .setTitle(session.tier === 'vip' ? 'Entrada VIP Aprovada — s4Tan' : 'Entrada Aprovada — s4Tan')
      .setDescription(
        `Sua verificação (${proofSummary}) foi aprovada pela administração.\n\nClique no botão **Pegar Link** abaixo para gerar seu convite único de entrada.\n\n**Aviso Anti-Leak:** O convite é excluído automaticamente após sua entrada. Se mais de uma pessoa entrar pelo link, todos os envolvidos são banidos.`,
      )
      .setFooter({ text: `Chave: ${session.keyCode}` })
      .setTimestamp();

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`s4tan_claim:${session.id}`)
        .setLabel('Pegar Link')
        .setStyle(ButtonStyle.Danger),
    );

    const dmMsg = await user.send({ embeds: [embed], components: [row] });
    session.status = 'dm_sent';
    session.dmMessageId = dmMsg.id;
    session.dmError = null;
    session.updatedAt = new Date().toISOString();
    saveDb(db);

    appendLog(
      'dm_sent',
      `DM de aprovação com botão "Pegar Link" enviada para ${session.discordUsername || session.discordUserId}.`,
      'Bot',
      session.id,
    );
    return { sent: true, error: null };
  } catch (err) {
    const msg =
      err instanceof Error
        ? `Não foi possível enviar DM (${err.message}). Verifique se a DM do usuário está aberta.`
        : 'Falha ao enviar DM.';
    session.dmError = msg;
    session.updatedAt = new Date().toISOString();
    saveDb(db);
    appendLog('dm_sent', `Falha ao enviar DM para ${session.discordUserId}: ${msg}`, 'Bot', session.id);
    return { sent: false, error: msg };
  }
}

export async function revokeInviteAndOptionallyBan(
  sessionId: string,
  shouldBan: boolean,
  reason: string,
): Promise<void> {
  const db = getDb();
  const session = db.sessions.find((s) => s.id === sessionId);
  if (!session) return;

  const cfg = getEffectiveBotConfig();
  if (activeClient && botState.status === 'online') {
    const guild = getTargetGuild(activeClient, cfg.guildId);
    await invalidateInviteAndCleanupDm(
      activeClient,
      guild,
      session,
      's4Tan: convite invalidado pela administração',
    );
    saveDb(db);
    if (guild && shouldBan) {
      const toBan = [
        ...session.joinedUserIds,
        ...(session.discordUserId ? [session.discordUserId] : []),
      ];
      await banUsersForLeak(guild, toBan, session, reason);
      return;
    }
  }

  if (shouldBan) {
    session.status = 'banned';
    session.banReason = reason;
    session.inviteUrl = null;
    session.inviteDeleted = true;
    session.updatedAt = new Date().toISOString();
    saveDb(db);
    appendLog('anti_leak_ban', `Sessão ${session.keyCode} banida pela administração: ${reason}`, 'Admin', session.id);
  }
}

export async function notifyAdminsNewPendingSession(sessionId: string): Promise<void> {
  const db = getDb();
  const session = db.sessions.find((s) => s.id === sessionId);
  if (!session || session.status !== 'pending_review' || !session.discordUserId) {
    return;
  }

  if (!activeClient || botState.status !== 'online') {
    return;
  }

  const cfg = getEffectiveBotConfig();
  if (!cfg.guildId) {
    appendLog(
      'bot_status',
      `Solicitação ${session.keyCode} aguardando revisão, mas nenhum servidor principal foi selecionado no painel ADM.`,
      'Bot',
      session.id,
    );
    return;
  }

  const guild = getTargetGuild(activeClient, cfg.guildId);
  if (!guild) return;

  const members = await guild.members.fetch().catch(() => guild.members.cache);
  const admins = Array.from(members.values()).filter(
    (m) => !m.user.bot && m.permissions.has(PermissionFlagsBits.Administrator),
  );

  if (admins.length === 0) {
    appendLog(
      'dm_sent',
      `Nenhum membro com permissão de Administrador encontrado no servidor ${guild.name} para enviar solicitação ${session.keyCode}.`,
      'Bot',
      session.id,
    );
    return;
  }

  const attachments: AttachmentBuilder[] = [];
  let totalBytes = 0;
  for (const proof of Object.values(session.proofs)) {
    if (!proof) continue;
    const resolved = path.resolve(UPLOADS_DIR, proof.filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      continue;
    }
    const stat = fs.statSync(resolved);
    if (totalBytes + stat.size > 23 * 1024 * 1024) {
      continue;
    }
    totalBytes += stat.size;
    attachments.push(
      new AttachmentBuilder(resolved, {
        name: `${proof.slot}_${proof.filename}`,
      }),
    );
  }

  const expectedSlots = getProofSlotsForTier(session.tier);
  const tierLabel =
    session.tier === 'vip'
      ? 'Membro VIP (2 BW Corte + 4 plaquinhas)'
      : 'Membro Normal (1 BW + 4 plaquinhas)';

  const embed = new EmbedBuilder()
    .setColor(session.tier === 'vip' ? 0xf59e0b : 0xdc2626)
    .setTitle(
      session.tier === 'vip'
        ? 'Nova Solicitação VIP — s4Tan'
        : 'Nova Solicitação de Acesso — s4Tan',
    )
    .setDescription(
      `Um candidato enviou **${tierLabel}** e conectou o Discord.\n\n**Candidato:** ${session.discordUsername || session.discordUserId} (<@${session.discordUserId}>)\n**Chave:** \`${session.keyCode}\`\n**Tipo:** ${session.tier === 'vip' ? 'VIP (Imune a banimento)' : 'Normal'}\n**Servidor:** ${guild.name}`,
    )
    .addFields(
      { name: 'Discord ID', value: session.discordUserId, inline: true },
      { name: 'Imagens', value: `${attachments.length}/${expectedSlots.length} anexadas`, inline: true },
    )
    .setFooter({ text: `Sessão: ${session.id}` })
    .setTimestamp();

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`s4tan_admin_approve:${session.id}`)
      .setLabel('Aprovar')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`s4tan_admin_reject:${session.id}`)
      .setLabel('Rejeitar')
      .setStyle(ButtonStyle.Danger),
  );

  let sentCount = 0;
  for (const adminMember of admins) {
    try {
      await adminMember.user.send({
        embeds: [embed],
        files: attachments,
        components: [row],
      });
      sentCount += 1;
    } catch {
      // Ignore admins with closed DMs
    }
  }

  appendLog(
    'dm_sent',
    `Solicitação ${session.keyCode} (${session.tier.toUpperCase()}) enviada com ${attachments.length} imagem(ns) para ${sentCount}/${admins.length} administrador(es) de ${guild.name}.`,
    'Bot',
    session.id,
  );
}
