import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  applySelectedGuild,
  getBotState,
  listBotGuilds,
  listGuildAdmins,
  listGuildTextChannels,
  notifyAdminsNewPendingSession,
  publishAccessPanel,
  revokeInviteAndOptionallyBan,
  sendApprovalDm,
  sendServerLog,
  startOrRestartBot,
} from './server/bot.ts';
import {
  ALL_PROOF_SLOTS,
  appendLog,
  createAccessKey,
  createPendingDiscordCode,
  getDb,
  getEffectiveBotConfig,
  getProofSlotsForTier,
  hashPasskey,
  maskSecret,
  redeemPendingDiscordCode,
  saveDb,
  signPayload,
  UPLOADS_DIR,
  verifyConstantTimeText,
  verifyScryptHash,
  verifySignedPayload,
  type AccessTier,
  type VerificationSession,
} from './server/store.ts';

const PORT = Number(process.env.PORT || 3000);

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

function isAllowedPublicOrigin(rawOrigin: string | undefined, req?: Request): boolean {
  if (!rawOrigin) return false;
  const envUrl = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
  const isEnvValid =
    Boolean(envUrl) &&
    !envUrl.includes('MY_APP_URL') &&
    (envUrl.startsWith('https://') || envUrl.startsWith('http://localhost'));

  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const reqHost = req?.get('host')?.toLowerCase();
    const forwardedHost = req?.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase();
    const matchesReqHost =
      (Boolean(reqHost) && parsed.host.toLowerCase() === reqHost) ||
      (Boolean(forwardedHost) && parsed.host.toLowerCase() === forwardedHost);

    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      (parsed.protocol === 'https:' &&
        (host.endsWith('.run.app') ||
          host.endsWith('.onrender.com') ||
          host.endsWith('.workers.dev') ||
          host.endsWith('.pages.dev') ||
          matchesReqHost)) ||
      (isEnvValid && parsed.origin === new URL(envUrl).origin)
    );
  } catch {
    return false;
  }
}

function getAllowedCallbackUrl(requestedOrigin?: string, req?: Request): string {
  const candidates = [
    requestedOrigin,
    req?.get('x-public-origin'),
    (() => {
      const fHost = req?.get('x-forwarded-host')?.split(',')[0]?.trim();
      if (!fHost) return undefined;
      const fProto = (req?.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https').toLowerCase();
      return `${fProto}://${fHost}`;
    })(),
  ];

  for (const candidate of candidates) {
    if (candidate && isAllowedPublicOrigin(candidate, req)) {
      return `${new URL(candidate).origin}/auth/callback`;
    }
  }

  const envUrl = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
  const isEnvValid =
    Boolean(envUrl) &&
    !envUrl.includes('MY_APP_URL') &&
    (envUrl.startsWith('https://') || envUrl.startsWith('http://localhost'));

  if (isEnvValid) {
    return `${envUrl.replace(/\/+$/, '')}/auth/callback`;
  }

  const reqHost = req?.get('host');
  if (reqHost && !reqHost.startsWith('localhost') && !reqHost.startsWith('127.0.0.1')) {
    return `https://${reqHost}/auth/callback`;
  }

  return `http://localhost:${PORT}/auth/callback`;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

function isValidAdminRequest(req: Request): boolean {
  const token = extractBearerToken(req);
  if (!token) return false;
  const payload = verifySignedPayload<AdminTokenPayload>(token);
  return Boolean(payload && payload.kind === 'admin');
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!isValidAdminRequest(req)) {
    res.status(401).json({ error: 'Autenticação administrativa necessária.' });
    return;
  }
  next();
}

function sanitizeSessionForCandidate(session: VerificationSession) {
  return {
    id: session.id,
    keyCode: session.keyCode,
    tier: session.tier,
    status: session.status,
    proofs: Object.values(session.proofs).map((p) => ({
      slot: p.slot,
      label: p.label,
      filename: p.filename,
      size: p.size,
      uploadedAt: p.uploadedAt,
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

const ALLOWED_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = ALLOWED_MIMES[file.mimetype] || 'jpg';
    cb(null, `${crypto.randomUUID()}.${ext}`);
  },
});

const uploadMiddleware = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 6,
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIMES[file.mimetype]) {
      cb(new Error('Formato inválido. Envie apenas PNG, JPG ou WEBP.'));
      return;
    }
    cb(null, true);
  },
});

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);

  // Allow cross-origin requests from Cloudflare Workers (.workers.dev/.pages.dev) and Render origins
  app.use((req, res, next) => {
    const reqOrigin = req.get('origin');
    if (reqOrigin && isAllowedPublicOrigin(reqOrigin, req)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-session-token',
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  // Public health check
  app.get('/api/health', (_req, res) => {
    const cfg = getEffectiveBotConfig();
    const bot = getBotState();
    res.json({
      ok: true,
      appName: 's4Tan login',
      botStatus: bot.status,
      botTag: bot.botTag,
      guildName: bot.guildName,
      oauthConfigured: Boolean(cfg.clientId && cfg.clientSecret),
    });
  });

  // Discord OAuth2 authorization URL generator
  app.get('/api/auth/discord/url', (req, res) => {
    const cfg = getEffectiveBotConfig();
    if (!cfg.clientId || !cfg.clientSecret) {
      res.status(400).json({
        error:
          'Discord OAuth2 não configurado. O administrador precisa definir Client ID e Client Secret no painel ADM ou nas variáveis do ambiente.',
      });
      return;
    }

    const purpose = req.query.purpose === 'session' ? 'session' : 'self_key';
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
    const requestedOrigin = typeof req.query.origin === 'string' ? req.query.origin : undefined;

    if (purpose === 'session') {
      if (!sessionId) {
        res.status(400).json({ error: 'ID da sessão ausente.' });
        return;
      }
      const db = getDb();
      const session = db.sessions.find((s) => s.id === sessionId);
      if (!session) {
        res.status(404).json({ error: 'Sessão não encontrada.' });
        return;
      }
      const sessionToken = req.headers['x-session-token'];
      if (typeof sessionToken !== 'string' || sessionToken !== session.clientToken) {
        res.status(401).json({ error: 'Token de sessão inválido.' });
        return;
      }
    }

    const redirectUri = getAllowedCallbackUrl(requestedOrigin, req);
    const returnOrigin =
      requestedOrigin && isAllowedPublicOrigin(requestedOrigin, req)
        ? new URL(requestedOrigin).origin
        : new URL(redirectUri).origin;

    const state = signPayload(
      {
        kind: 'oauth_state',
        purpose,
        sessionId,
        redirectUri,
        returnOrigin,
        nonce: crypto.randomBytes(12).toString('hex'),
      } satisfies Omit<OAuthStatePayload, 'exp'>,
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

    res.json({
      url: `https://discord.com/oauth2/authorize?${params.toString()}`,
      callbackUrl: redirectUri,
    });
  });

  // Discord OAuth2 callback handler: direct redirect straight back into main app
  const handleOAuthCallback = async (req: Request, res: Response) => {
    const fallbackOrigin = getAllowedCallbackUrl(undefined, req).replace(/\/auth\/callback$/, '');
    const redirectWithError = (message: string, targetOrigin?: string) => {
      const base =
        targetOrigin && isAllowedPublicOrigin(targetOrigin, req) ? targetOrigin : fallbackOrigin;
      res.redirect(302, `${base}/?dc_error=${encodeURIComponent(message)}`);
    };

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const stateRaw = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    const state = verifySignedPayload<OAuthStatePayload>(stateRaw);
    const targetOrigin =
      state?.returnOrigin ||
      (state?.redirectUri ? new URL(state.redirectUri).origin : fallbackOrigin);

    if (oauthError) {
      redirectWithError('Autorização cancelada no Discord. Tente novamente.', targetOrigin);
      return;
    }

    if (!code || !state || state.kind !== 'oauth_state') {
      redirectWithError('Sessão de login expirada. Tente conectar o Discord novamente.', targetOrigin);
      return;
    }

    const cfg = getEffectiveBotConfig();
    if (!cfg.clientId || !cfg.clientSecret) {
      redirectWithError('Client ID ou Client Secret não configurados no servidor.', targetOrigin);
      return;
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
        redirectWithError(
          'Erro ao validar login com o Discord. Verifique se o Redirect URI está cadastrado no Discord Developer Portal.',
          targetOrigin,
        );
        return;
      }

      const tokenData = (await tokenResp.json()) as { access_token?: string };
      if (!tokenData.access_token) {
        redirectWithError('Resposta inválida do Discord.', targetOrigin);
        return;
      }

      const userResp = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });

      if (!userResp.ok) {
        redirectWithError('Não foi possível carregar seu perfil do Discord.', targetOrigin);
        return;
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

      const discordToken = signPayload(
        {
          kind: 'discord_oauth',
          discordUserId: discordUser.id,
          discordUsername: displayUsername,
          discordAvatar: avatarUrl,
        } satisfies Omit<DiscordProofTokenPayload, 'exp'>,
        3600,
      );

      let restoredClientToken: string | null = null;

      // If initiated from an active session, bind immediately on server
      if (state.purpose === 'session' && state.sessionId) {
        const db = getDb();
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
          saveDb(db);
          appendLog(
            'discord_connected',
            `Conta Discord ${displayUsername} (${discordUser.id}) conectada à sessão ${session.keyCode}.`,
            displayUsername,
            session.id,
          );
          if (becamePending) {
            void notifyAdminsNewPendingSession(session.id);
          }
        }
      }

      const autoCode = createPendingDiscordCode({
        discordUserId: discordUser.id,
        discordUsername: displayUsername,
        discordAvatar: avatarUrl,
        discordToken,
        purpose: state.purpose,
        sessionId: state.sessionId,
        sessionClientToken: restoredClientToken,
      });

      res.redirect(
        302,
        `${targetOrigin}/?dc_auto=${encodeURIComponent(autoCode)}&dc_mode=${encodeURIComponent(state.purpose)}`,
      );
    } catch {
      redirectWithError('Erro inesperado ao conectar ao Discord. Tente novamente.', targetOrigin);
    }
  };

  app.get(['/auth/callback', '/auth/callback/'], handleOAuthCallback);

  // Redeem one-time Discord activation code (used automatically after direct OAuth redirect)
  app.post('/api/auth/discord/redeem-code', (req, res) => {
    const rawCode = typeof req.body?.code === 'string' ? req.body.code : '';
    const redeemed = redeemPendingDiscordCode(rawCode);
    if (!redeemed) {
      res.status(404).json({
        error: 'Conexão expirada. Faça login novamente no Discord.',
      });
      return;
    }

    let updatedSession: ReturnType<typeof sanitizeSessionForCandidate> | null = null;
    const sessionId =
      (typeof req.body?.sessionId === 'string' && req.body.sessionId) ||
      redeemed.sessionId ||
      null;
    const sessionToken =
      (typeof req.body?.sessionToken === 'string' && req.body.sessionToken) ||
      redeemed.sessionClientToken ||
      null;

    if (sessionId && sessionToken) {
      const db = getDb();
      const session = db.sessions.find((s) => s.id === sessionId);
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
        saveDb(db);
        appendLog(
          'discord_connected',
          `Conta Discord ${redeemed.discordUsername} ativada na sessão ${session.keyCode}.`,
          redeemed.discordUsername,
          session.id,
        );
        if (becamePending) {
          void notifyAdminsNewPendingSession(session.id);
        }
        updatedSession = sanitizeSessionForCandidate(session);
      }
    }

    res.json({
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
  });

  // Self-service key generation (requires connecting Discord to the bot first!)
  app.post('/api/keys/self-generate', (req, res) => {
    const discordToken = typeof req.body?.discordToken === 'string' ? req.body.discordToken : '';
    const verified = verifySignedPayload<DiscordProofTokenPayload>(discordToken);
    if (!verified || verified.kind !== 'discord_oauth') {
      res.status(401).json({
        error: 'Você precisa conectar sua conta Discord ao bot antes de gerar uma chave.',
      });
      return;
    }

    const db = getDb();
    const existingActive = db.keys.find(
      (k) =>
        k.source === 'website_self' &&
        k.createdByDiscordId === verified.discordUserId &&
        k.status === 'active',
    );

    if (existingActive) {
      res.json({
        key: existingActive.code,
        tier: existingActive.tier,
        reused: true,
        user: {
          id: verified.discordUserId,
          username: verified.discordUsername,
          avatar: verified.discordAvatar,
        },
      });
      return;
    }

    const created = createAccessKey({
      source: 'website_self',
      tier: 'normal',
      createdByDiscordId: verified.discordUserId,
      createdByDiscordTag: verified.discordUsername,
      note: 'Gerada pelo site após conexão Discord',
    });

    void sendServerLog({
      title: 'Código Gerado pelo Site',
      color: 0xf59e0b,
      description: `Código \`${created.code}\` (**NORMAL**) gerado pelo site por <@${verified.discordUserId}> (**${verified.discordUsername}**).`,
    });

    res.json({
      key: created.code,
      tier: created.tier,
      reused: false,
      user: {
        id: verified.discordUserId,
        username: verified.discordUsername,
        avatar: verified.discordAvatar,
      },
    });
  });

  // Open a login verification session using an access key
  app.post('/api/sessions/open', (req, res) => {
    const rawKey = typeof req.body?.keyCode === 'string' ? req.body.keyCode.trim().toUpperCase() : '';
    if (!rawKey) {
      res.status(400).json({ error: 'Informe uma chave de acesso válida.' });
      return;
    }

    const db = getDb();
    const keyRecord = db.keys.find((k) => k.code.toUpperCase() === rawKey);
    if (!keyRecord) {
      res.status(404).json({ error: 'Chave de acesso não encontrada.' });
      return;
    }

    if (keyRecord.status === 'revoked') {
      res.status(403).json({ error: 'Esta chave de acesso foi revogada.' });
      return;
    }

    if (keyRecord.status === 'used' && keyRecord.sessionId) {
      const existingSession = db.sessions.find((s) => s.id === keyRecord.sessionId);
      if (existingSession) {
        const providedToken =
          typeof req.body?.clientToken === 'string' ? req.body.clientToken : '';
        if (providedToken && providedToken === existingSession.clientToken) {
          res.json({
            session: sanitizeSessionForCandidate(existingSession),
            clientToken: existingSession.clientToken,
          });
          return;
        }
        // Allow status-only preview or reject if already taken without token
        if (existingSession.status === 'awaiting_upload') {
          res.json({
            session: sanitizeSessionForCandidate(existingSession),
            clientToken: existingSession.clientToken,
          });
          return;
        }
        res.status(409).json({
          error:
            'Esta chave já abriu uma sessão em andamento. Use "Verificar Status" com o ID da sua sessão ou solicite uma nova chave.',
        });
        return;
      }
    }

    const now = new Date().toISOString();
    const session: VerificationSession = {
      id: crypto.randomUUID(),
      clientToken: crypto.randomBytes(24).toString('hex'),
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
    saveDb(db);

    appendLog(
      'session_opened',
      `Sessão aberta com a chave ${keyRecord.code} (${session.tier.toUpperCase()}).`,
      keyRecord.createdByDiscordTag || 'Candidato',
      session.id,
    );

    res.json({
      session: sanitizeSessionForCandidate(session),
      clientToken: session.clientToken,
    });
  });

  // Check session status by session ID or key code (sanitized)
  app.post('/api/sessions/status-lookup', (req, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query) {
      res.status(400).json({ error: 'Informe a chave de acesso ou o ID da sessão.' });
      return;
    }

    const db = getDb();
    const upper = query.toUpperCase();
    const session = db.sessions.find(
      (s) => s.keyCode.toUpperCase() === upper || s.id === query,
    );

    if (!session) {
      res.status(404).json({ error: 'Nenhuma sessão encontrada para esta chave ou ID.' });
      return;
    }

    res.json({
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
  });

  // Get candidate session details (authenticated by x-session-token)
  app.get('/api/sessions/:id', (req, res) => {
    const db = getDb();
    const session = db.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    const sessionToken = req.headers['x-session-token'];
    if (
      !isValidAdminRequest(req) &&
      (typeof sessionToken !== 'string' || sessionToken !== session.clientToken)
    ) {
      res.status(401).json({ error: 'Acesso negado à sessão.' });
      return;
    }
    res.json({ session: sanitizeSessionForCandidate(session) });
  });

  // Upload proof images (1 BW + 4 plaquinhas for Normal, or 2 BW corte + 4 plaquinhas for VIP)
  const proofFieldsUpload = uploadMiddleware.fields(
    ALL_PROOF_SLOTS.map((s) => ({ name: s.slot, maxCount: 1 })),
  );

  app.post('/api/sessions/:id/upload', (req, res) => {
    const db = getDb();
    const session = db.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }

    const sessionToken = req.headers['x-session-token'];
    if (typeof sessionToken !== 'string' || sessionToken !== session.clientToken) {
      res.status(401).json({ error: 'Token da sessão inválido.' });
      return;
    }

    if (session.status === 'banned' || session.status === 'rejected') {
      res.status(403).json({ error: 'Esta sessão não aceita novos envios.' });
      return;
    }

    proofFieldsUpload(req, res, (err) => {
      if (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Erro ao processar arquivos.',
        });
        return;
      }

      const filesMap = (req.files || {}) as Record<string, Express.Multer.File[]>;
      const now = new Date().toISOString();
      const expectedSlots = getProofSlotsForTier(session.tier);

      for (const slotMeta of expectedSlots) {
        const list = filesMap[slotMeta.slot];
        if (list && list[0]) {
          const uploaded = list[0];
          // Remove old file if replacing
          const old = session.proofs[slotMeta.slot];
          if (old) {
            const oldPath = path.resolve(UPLOADS_DIR, old.filename);
            if (oldPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(oldPath)) {
              fs.unlinkSync(oldPath);
            }
          }
          session.proofs[slotMeta.slot] = {
            slot: slotMeta.slot,
            label: slotMeta.title,
            filename: uploaded.filename,
            mimeType: uploaded.mimetype,
            size: uploaded.size,
            uploadedAt: now,
          };
        }
      }

      const uploadedCount = expectedSlots.filter((s) => Boolean(session.proofs[s.slot])).length;
      if (uploadedCount < expectedSlots.length) {
        saveDb(db);
        const desc = session.tier === 'vip' ? '2 BW corte + 4 plaquinhas' : '1 BW + 4 plaquinhas';
        res.status(400).json({
          error: `Envie todas as ${expectedSlots.length} imagens obrigatórias (${desc}). Recebidas: ${uploadedCount}/${expectedSlots.length}.`,
          session: sanitizeSessionForCandidate(session),
        });
        return;
      }

      session.status = session.discordUserId ? 'pending_review' : 'awaiting_discord';
      session.updatedAt = now;
      saveDb(db);

      const desc = session.tier === 'vip' ? '2 BW corte + 4 plaquinhas' : '1 BW + 4 plaquinhas';
      appendLog(
        'proofs_uploaded',
        `${expectedSlots.length} imagens (${desc}) enviadas na sessão ${session.keyCode}.`,
        session.discordUsername || 'Candidato',
        session.id,
      );

      if (session.status === 'pending_review') {
        void notifyAdminsNewPendingSession(session.id);
      }

      res.json({ session: sanitizeSessionForCandidate(session) });
    });
  });

  // Bind verified Discord OAuth token to a session
  app.post('/api/sessions/:id/connect-discord', (req, res) => {
    const db = getDb();
    const session = db.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }

    const sessionToken = req.headers['x-session-token'];
    if (typeof sessionToken !== 'string' || sessionToken !== session.clientToken) {
      res.status(401).json({ error: 'Token da sessão inválido.' });
      return;
    }

    if (session.status === 'banned' || session.status === 'rejected') {
      res.status(403).json({ error: 'Sessão bloqueada.' });
      return;
    }

    const discordToken = typeof req.body?.discordToken === 'string' ? req.body.discordToken : '';
    const verified = verifySignedPayload<DiscordProofTokenPayload>(discordToken);
    if (!verified || verified.kind !== 'discord_oauth') {
      res.status(401).json({ error: 'Conexão OAuth do Discord inválida ou expirada.' });
      return;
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
    saveDb(db);

    appendLog(
      'discord_connected',
      `Conta Discord ${verified.discordUsername} vinculada à sessão ${session.keyCode}.`,
      verified.discordUsername,
      session.id,
    );

    if (becamePending) {
      void notifyAdminsNewPendingSession(session.id);
    }

    res.json({ session: sanitizeSessionForCandidate(session) });
  });

  // Protected proof image retrieval (Admin Bearer OR owning x-session-token)
  app.get('/api/proofs/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!/^[a-f0-9-]+\.(jpg|jpeg|png|webp)$/.test(filename)) {
      res.status(400).json({ error: 'Nome de arquivo inválido.' });
      return;
    }

    const isAdmin = isValidAdminRequest(req);
    const sessionToken = req.headers['x-session-token'];

    const db = getDb();
    if (!isAdmin) {
      if (typeof sessionToken !== 'string') {
        res.status(401).json({ error: 'Autorização necessária.' });
        return;
      }
      const ownsFile = db.sessions.some(
        (s) =>
          s.clientToken === sessionToken &&
          Object.values(s.proofs).some((p) => p?.filename === filename),
      );
      if (!ownsFile) {
        res.status(403).json({ error: 'Acesso negado a esta imagem.' });
        return;
      }
    }

    const resolvedPath = path.resolve(UPLOADS_DIR, filename);
    if (!resolvedPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: 'Imagem não encontrada.' });
      return;
    }

    res.sendFile(resolvedPath);
  });

  // Admin auth status
  app.get('/api/admin/status', (req, res) => {
    const db = getDb();
    const envPasskey = (process.env.ADMIN_PASSKEY || '').trim();
    const passkeyConfigured = Boolean(envPasskey || db.adminPasskeyHash);
    res.json({
      passkeyConfigured,
      envManaged: Boolean(envPasskey),
      authenticated: isValidAdminRequest(req),
    });
  });

  // One-time first-run Admin Passkey claim (disabled if ADMIN_PASSKEY env var is set or already claimed)
  app.post('/api/admin/claim', (req, res) => {
    const envPasskey = (process.env.ADMIN_PASSKEY || '').trim();
    const db = getDb();
    if (envPasskey || db.adminPasskeyHash) {
      res.status(409).json({
        error: 'A chave administrativa já está configurada. Faça login normalmente.',
      });
      return;
    }

    const passkey = typeof req.body?.passkey === 'string' ? req.body.passkey.trim() : '';
    if (passkey.length < 6) {
      res.status(400).json({ error: 'A chave admin deve ter pelo menos 6 caracteres.' });
      return;
    }

    db.adminPasskeyHash = hashPasskey(passkey);
    saveDb(db);

    const token = signPayload(
      { kind: 'admin', iat: Math.floor(Date.now() / 1000) } satisfies Omit<AdminTokenPayload, 'exp'>,
      43200,
    );
    appendLog('bot_status', 'Chave administrativa configurada no primeiro acesso.', 'Admin');
    res.json({ token });
  });

  // Admin login verification
  app.post('/api/admin/login', (req, res) => {
    const passkey = typeof req.body?.passkey === 'string' ? req.body.passkey.trim() : '';
    if (!passkey) {
      res.status(400).json({ error: 'Digite a chave administrativa.' });
      return;
    }

    const envPasskey = (process.env.ADMIN_PASSKEY || '').trim();
    const db = getDb();

    let valid = false;
    if (envPasskey) {
      valid = verifyConstantTimeText(passkey, envPasskey);
    } else if (db.adminPasskeyHash) {
      valid = verifyScryptHash(passkey, db.adminPasskeyHash);
    } else {
      res.status(409).json({
        error: 'Nenhuma chave admin configurada ainda. Use a configuração de primeiro acesso.',
      });
      return;
    }

    if (!valid) {
      res.status(401).json({ error: 'Chave administrativa incorreta.' });
      return;
    }

    const token = signPayload(
      { kind: 'admin', iat: Math.floor(Date.now() / 1000) } satisfies Omit<AdminTokenPayload, 'exp'>,
      43200,
    );
    res.json({ token });
  });

  // Admin dashboard data
  app.get('/api/admin/overview', requireAdmin, async (req, res) => {
    const db = getDb();
    const cfg = getEffectiveBotConfig();
    const requestedOrigin = typeof req.query.origin === 'string' ? req.query.origin : undefined;
    const [guilds, admins, channels] = await Promise.all([
      listBotGuilds(),
      cfg.guildId ? listGuildAdmins(cfg.guildId) : Promise.resolve([]),
      cfg.guildId ? listGuildTextChannels(cfg.guildId) : Promise.resolve([]),
    ]);

    res.json({
      sessions: db.sessions.map((s) => ({
        ...s,
        clientToken: undefined,
        proofs: Object.values(s.proofs),
      })),
      keys: db.keys,
      logs: db.logs.slice(0, 120),
      bot: getBotState(),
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
        oauthCallbackUrl: getAllowedCallbackUrl(requestedOrigin, req),
        envOverrides: {
          botToken: Boolean(process.env.DISCORD_BOT_TOKEN || process.env.BOT_TOKEN),
          clientId: Boolean(process.env.DISCORD_CLIENT_ID || process.env.CLIENT_ID),
          clientSecret: Boolean(process.env.DISCORD_CLIENT_SECRET || process.env.CLIENT_SECRET),
        },
      },
    });
  });

  // Admin list Discord guilds the bot belongs to
  app.get('/api/admin/guilds', requireAdmin, async (_req, res) => {
    const cfg = getEffectiveBotConfig();
    const guilds = await listBotGuilds();
    res.json({
      guilds,
      selectedGuildId: cfg.guildId,
      bot: getBotState(),
    });
  });

  // Admin list text channels of selected server
  app.get('/api/admin/channels', requireAdmin, async (_req, res) => {
    const cfg = getEffectiveBotConfig();
    const channels = cfg.guildId ? await listGuildTextChannels(cfg.guildId) : [];
    res.json({ channels });
  });

  // Admin select mandatory target Discord server
  app.post('/api/admin/select-guild', requireAdmin, async (req, res) => {
    const guildId = typeof req.body?.guildId === 'string' ? req.body.guildId.trim() : '';
    if (!/^\d{15,22}$/.test(guildId)) {
      res.status(400).json({ error: 'Selecione um servidor Discord válido.' });
      return;
    }

    const guilds = await listBotGuilds();
    if (guilds.length > 0 && !guilds.some((g) => g.id === guildId)) {
      res.status(404).json({ error: 'O bot não está neste servidor. Adicione o bot primeiro.' });
      return;
    }

    const db = getDb();
    db.botConfig.guildId = guildId;
    saveDb(db);

    const bot = await applySelectedGuild(guildId);
    const [admins, channels] = await Promise.all([
      listGuildAdmins(guildId),
      listGuildTextChannels(guildId),
    ]);
    res.json({ ok: true, bot, admins, channels });
  });

  // Admin publish styled "Pedir Acesso" panel with custom emojis
  app.post('/api/admin/publish-access-panel', requireAdmin, async (req, res) => {
    const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : '';
    if (!/^\d{15,22}$/.test(channelId)) {
      res.status(400).json({ error: 'Selecione um canal válido para publicar o painel de acesso.' });
      return;
    }

    const requestedOrigin = typeof req.body?.origin === 'string' ? req.body.origin : undefined;
    const callbackUrl = getAllowedCallbackUrl(requestedOrigin, req);
    const publicSiteUrl = callbackUrl.replace(/\/auth\/callback$/, '');

    const db = getDb();
    db.botConfig.accessPanelChannelId = channelId;
    db.botConfig.publicSiteUrl = publicSiteUrl;
    saveDb(db);

    const result = await publishAccessPanel(channelId, publicSiteUrl);
    if (!result.ok) {
      res.status(400).json({ error: result.error || 'Falha ao publicar painel no canal.' });
      return;
    }
    res.json({ ok: true, emojisCount: result.emojisCount ?? 0 });
  });

  // Admin generate access keys (Normal or VIP)
  app.post('/api/admin/keys', requireAdmin, (req, res) => {
    const note = typeof req.body?.note === 'string' ? req.body.note : '';
    const tier: AccessTier = req.body?.tier === 'vip' ? 'vip' : 'normal';
    const countRaw = Number(req.body?.count || 1);
    const count = Math.min(Math.max(Number.isFinite(countRaw) ? Math.floor(countRaw) : 1, 1), 10);

    const created = [];
    for (let i = 0; i < count; i++) {
      const k = createAccessKey({
        source: 'admin',
        tier,
        note,
      });
      created.push(k);
    }

    void sendServerLog({
      title: 'Código(s) Gerado(s) pelo Painel ADM',
      color: tier === 'vip' ? 0xf59e0b : 0x3b82f6,
      description: `Códigos criados no painel: ${created.map((c) => `\`${c.code}\``).join(', ')} (**${tier.toUpperCase()}**).`,
    });

    res.json({ keys: created });
  });

  // Admin revoke key
  app.post('/api/admin/keys/:code/revoke', requireAdmin, (req, res) => {
    const db = getDb();
    const target = db.keys.find((k) => k.code === req.params.code);
    if (!target) {
      res.status(404).json({ error: 'Chave não encontrada.' });
      return;
    }
    if (target.status !== 'active') {
      res.status(400).json({ error: 'Somente chaves ativas podem ser revogadas.' });
      return;
    }
    target.status = 'revoked';
    saveDb(db);
    appendLog('key_created', `Chave ${target.code} revogada pela administração.`, 'Admin');
    res.json({ ok: true });
  });

  // Admin approve session -> sends DM with "Pegar Link" button
  app.post('/api/admin/sessions/:id/approve', requireAdmin, async (req, res) => {
    const db = getDb();
    const session = db.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    if (!session.discordUserId) {
      res.status(400).json({
        error: 'O candidato ainda não conectou a conta do Discord ao bot.',
      });
      return;
    }
    if (session.status === 'banned') {
      res.status(400).json({ error: 'Sessão já foi banida pelo sistema Anti-Leak.' });
      return;
    }

    session.status = 'approved';
    session.rejectReason = null;
    session.updatedAt = new Date().toISOString();
    saveDb(db);

    appendLog(
      'approved',
      `Sessão ${session.keyCode} (${session.discordUsername || session.discordUserId}) aprovada pela administração.`,
      'Admin',
      session.id,
    );

    const dmResult = await sendApprovalDm(session.id);
    void sendServerLog({
      title: 'Código Aceito e Aprovado (Painel Web)',
      color: 0x10b981,
      description: `O código \`${session.keyCode}\` (**${session.tier.toUpperCase()}**) de <@${session.discordUserId}> (**${session.discordUsername || session.discordUserId}**) foi **aceito** pela administração.`,
    });

    res.json({
      ok: true,
      dmSent: dmResult.sent,
      dmError: dmResult.error,
    });
  });

  // Admin resend DM
  app.post('/api/admin/sessions/:id/resend-dm', requireAdmin, async (req, res) => {
    const dmResult = await sendApprovalDm(req.params.id);
    res.json({
      ok: dmResult.sent,
      dmSent: dmResult.sent,
      dmError: dmResult.error,
    });
  });

  // Admin reject session
  app.post('/api/admin/sessions/:id/reject', requireAdmin, async (req, res) => {
    const db = getDb();
    const session = db.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 240)
        : 'Provas recusadas pela administração.';

    await revokeInviteAndOptionallyBan(session.id, false, reason);
    session.status = 'rejected';
    session.rejectReason = reason;
    session.updatedAt = new Date().toISOString();
    saveDb(db);

    appendLog(
      'rejected',
      `Sessão ${session.keyCode} rejeitada. Motivo: ${reason}`,
      'Admin',
      session.id,
    );
    void sendServerLog({
      title: 'Código Rejeitado (Painel Web)',
      color: 0xef4444,
      description: `O pedido do código \`${session.keyCode}\` foi rejeitado. Motivo: ${reason}`,
    });
    res.json({ ok: true });
  });

  // Admin manual ban + invite revocation
  app.post('/api/admin/sessions/:id/ban', requireAdmin, async (req, res) => {
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 240)
        : 'Banimento manual pela administração s4Tan.';
    await revokeInviteAndOptionallyBan(req.params.id, true, reason);
    res.json({ ok: true });
  });

  // Admin save bot & OAuth2 credentials & channels
  app.post('/api/admin/bot-config', requireAdmin, async (req, res) => {
    const db = getDb();
    const body = req.body || {};

    if (typeof body.botToken === 'string' && body.botToken.trim()) {
      db.botConfig.botToken = body.botToken.trim();
    }
    if (typeof body.clientId === 'string') {
      db.botConfig.clientId = body.clientId.trim();
    }
    if (typeof body.clientSecret === 'string' && body.clientSecret.trim()) {
      db.botConfig.clientSecret = body.clientSecret.trim();
    }
    if (typeof body.guildId === 'string') {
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

    saveDb(db);
    appendLog('bot_status', 'Configurações do bot e canais atualizadas pelo Admin.', 'Admin');
    const bot = await startOrRestartBot();
    res.json({ ok: true, bot });
  });

  app.post('/api/admin/bot-reconnect', requireAdmin, async (_req, res) => {
    const bot = await startOrRestartBot();
    res.json({ ok: true, bot });
  });

  // Never return SPA HTML for unknown /api/* routes
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Rota da API não encontrada.' });
  });

  // Vite middleware (dev) or static dist serving (production / Render)
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`s4Tan login server running on port ${PORT}`);
    // Boot Discord bot asynchronously if configured
    void startOrRestartBot();
  });
}

void startServer();
