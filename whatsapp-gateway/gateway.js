/**
 * WhatsApp Multi-Profile Gateway (Baileys)
 *
 * Isolates sessions per workspace in `auth_session/<sessionId>` and delegates
 * version lookup, licensing, security checks, session utilities, LID/contact
 * resolution, and REST endpoints to cohesive modules under `./lib/`.
 */

const {
  default: makeWASocket,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  Browsers,
} = require("@whiskeysockets/baileys");
const QRCode = require("qrcode");
const express = require("express");
const pino = require("pino");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");

const { createWaVersionStore } = require("./lib/wa-version");
const { checkGatewayLicense } = require("./lib/license");
const {
  createIsValidSessionId,
  createRequireGatewayAuth,
  isSafePublicHttpsUrl,
  escapeHtml,
  maskJidOrPhone,
} = require("./lib/security");
const {
  cleanAuthDirPreservingContacts,
  computeSessionSyncHealth,
  createSimpleCache,
  createAntiEchoTracker,
  isSocketOpen,
  createNextWebhookPoster,
  createRawMessageStore,
  unwrapMessageContent,
} = require("./lib/session-utils");
const {
  resolvePhoneFromLid,
  resolveRealPhoneForMessage,
  resolveCanonicalSendJid,
  getGroupInfoCached,
  mergeSessionContacts,
  clearCorruptedSignalSessionsForSender,
} = require("./lib/jid-contacts");
const { registerGatewayRoutes } = require("./lib/routes");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  next();
});

const PORT = 5006;
const NEXT_PORT = process.env.NEXT_PORT || "3000";
const NEXT_WEBHOOK_URL =
  process.env.NEXT_WEBHOOK_URL || `http://127.0.0.1:${NEXT_PORT}/api/webhooks/whatsapp`;
const APP_SECRET_RAW = (process.env.APP_SECRET || "").trim();
const IS_PROD_GATEWAY = process.env.NODE_ENV === "production";
const INSECURE_FALLBACK = "studio_bot_app_secret_2026";
if (IS_PROD_GATEWAY && (!APP_SECRET_RAW || APP_SECRET_RAW === INSECURE_FALLBACK || APP_SECRET_RAW.length < 16)) {
  console.error("[GATEWAY SECURITY ERROR] Strong APP_SECRET (>=16 chars) is required in production.");
  process.exit(1);
}
const APP_SECRET = APP_SECRET_RAW || INSECURE_FALLBACK;
const GATEWAY_BASE_SECRET = (process.env.WHATSAPP_GATEWAY_SECRET || "").trim() || APP_SECRET;
const GATEWAY_AUTH_SECRET = crypto
  .createHmac("sha256", GATEWAY_BASE_SECRET)
  .update("atendeai-gateway-v1")
  .digest("hex");
const AUTH_BASE_DIR =
  process.env.AUTH_DIR ||
  (fs.existsSync("/data") ? "/data/auth_session" : path.join(__dirname, "auth_session"));

const isValidSessionId = createIsValidSessionId(AUTH_BASE_DIR);
const requireGatewayAuth = createRequireGatewayAuth(GATEWAY_AUTH_SECRET);
const { getLatestWaVersion } = createWaVersionStore({
  authBaseDir: AUTH_BASE_DIR,
  fetchLatestBaileysVersion,
});
const antiEcho = createAntiEchoTracker();
const rawMessages = createRawMessageStore();

let isShuttingDown = false;
const postToNextWithRetry = createNextWebhookPoster({
  appSecret: APP_SECRET,
  isShuttingDown: () => isShuttingDown,
});

// Process error guards to prevent crash from unexpected disconnects
process.on("uncaughtException", (err) => {
  console.error("[GATEWAY UNCAUGHT EXCEPTION]", err.message);
});

process.on("unhandledRejection", (reason) => {
  console.error("[GATEWAY UNHANDLED REJECTION]", reason);
});

// Dynamic Sessions Map - Zero hardcoded profiles or pre-baked sessions
const SESSIONS = {};

function getOrCreateSession(sessionId) {
  if (!isValidSessionId(sessionId)) {
    throw new Error(`Invalid sessionId: ${sessionId}`);
  }
  if (!SESSIONS[sessionId]) {
    SESSIONS[sessionId] = {
      id: sessionId,
      apelido: `Instância ${sessionId}`,
      sock: null,
      status: "DISCONNECTED",
      qr: null,
      connectedNumber: null,
      userLid: null,
      lastConnected: null,
      connectedAt: 0,
      receivedPendingNotifications: false,
      syncStuck: false,
      needsQrRepair: false,
      syncStuckAutoReconnected: false,
      decryptFailures: 0,
      statusSyncedToNext: false,
      lastEventAt: 0,
      starting: false,
      connectingStartedAt: 0,
      authDir: path.join(AUTH_BASE_DIR, sessionId),
      reconnectTimer: null,
      consecutive405: 0,
      consecutiveFailures: 0,
      contacts: new Map(),
      lidToPhone: new Map(),
      resolvedJidCache: new Map(),
      groupMetaCache: new Map(),
      rawGroupMetaCache: createSimpleCache(300_000, 500),
      msgRetryCounterCache: createSimpleCache(300_000, 2000),
      lastSessionResetAt: new Map(),
      signalKeys: null,
    };
    const contactsFile = path.join(SESSIONS[sessionId].authDir, "contacts-cache.json");
    if (fs.existsSync(contactsFile)) {
      try {
        const list = JSON.parse(fs.readFileSync(contactsFile, "utf8"));
        for (const c of list || []) {
          if (c?.phone) SESSIONS[sessionId].contacts.set(c.phone, c);
        }
      } catch {}
    }
  }
  return SESSIONS[sessionId];
}

async function handleIncomingMessage(session, sock, profileId, msg, type) {
  const remoteJid = msg?.key?.remoteJid || "";
  if (!remoteJid || remoteJid.includes("status@broadcast")) {
    return;
  }
  const isGroup = remoteJid.includes("@g.us");
  const msgId = msg?.key?.id;

  if (!msg?.message) {
    const stubReason = Array.isArray(msg?.messageStubParameters)
      ? msg.messageStubParameters.join(" | ")
      : "";
    if (msg?.messageStubType === 2 || stubReason) {
      session.decryptFailures = (session.decryptFailures || 0) + 1;
      console.warn(
        `[GATEWAY DECRYPT FAIL] profile=${profileId} remote=${maskJidOrPhone(remoteJid)} participant=${maskJidOrPhone(msg?.key?.participant || "")} id=${msgId || "?"} fromMe=${Boolean(msg?.key?.fromMe)} reason=${stubReason || "ciphertext"}`,
      );
      if (/bad mac|no matching sessions|no session record|invalid prekey/i.test(stubReason)) {
        const suspectJid = msg?.key?.participant || remoteJid;
        await clearCorruptedSignalSessionsForSender(session, suspectJid);
        if (msg?.key?.remoteJidAlt && msg.key.remoteJidAlt !== suspectJid) {
          await clearCorruptedSignalSessionsForSender(session, msg.key.remoteJidAlt);
        }
        if (typeof sock?.assertSessions === "function" && suspectJid) {
          sock.assertSessions([suspectJid], true).catch(() => {});
        }
      }
    }
    if (isGroup) {
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId || "?"} reason=no_message_stub(${msg?.messageStubType ?? "none"})`,
      );
    }
    return;
  }

  if (!msgId) {
    if (isGroup) {
      console.log(`[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} reason=no_msg_id`);
    }
    return;
  }

  if (antiEcho.botSentMsgIds.has(msgId)) {
    if (isGroup) {
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId} reason=botSentMsgIds`,
      );
    }
    return;
  }

  if (antiEcho.processedMsgIds.has(msgId)) {
    if (isGroup) {
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId} reason=already_processed`,
      );
    }
    return;
  }

  const rawTs = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0);
  const ageSec = rawTs > 0 ? Math.floor(Date.now() / 1000) - rawTs : 0;
  if (type === "append" && rawTs > 0 && ageSec > 120) {
    if (isGroup) {
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId} reason=stale_append(${ageSec}s)`,
      );
    } else {
      console.log(
        `[GATEWAY SKIP STALE APPEND] perfil: ${profileId} | remote: ${maskJidOrPhone(remoteJid)} | idade: ${ageSec}s`,
      );
    }
    return;
  }

  const unwrapped = unwrapMessageContent(msg.message);
  if (!unwrapped) {
    if (isGroup) {
      const keys = Object.keys(msg.message || {}).join(",");
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId} reason=unwrap_null(${keys})`,
      );
    }
    return;
  }

  const isAudio = Boolean(unwrapped.audioMessage);
  const isImage = Boolean(unwrapped.imageMessage);
  const text = (
    unwrapped.conversation ||
    unwrapped.extendedTextMessage?.text ||
    unwrapped.imageMessage?.caption ||
    unwrapped.videoMessage?.caption ||
    (isAudio ? "[Mensagem de Áudio]" : isImage ? "[Imagem recebida]" : "")
  ).trim();

  if (!text && !isAudio && !isImage) {
    if (isGroup) {
      const keys = Object.keys(unwrapped || {}).join(",");
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId} reason=empty_text(${keys})`,
      );
    }
    return;
  }

  let mediaPayload = null;
  if (isAudio || isImage) {
    try {
      const mediaBuffer = await downloadMediaMessage(
        msg,
        "buffer",
        {},
        { logger: pino({ level: "silent" }), reuploadRequest: sock.updateMediaMessage },
      );
      if (
        Buffer.isBuffer(mediaBuffer) &&
        mediaBuffer.length > 0 &&
        mediaBuffer.length <= 6 * 1024 * 1024
      ) {
        mediaPayload = {
          kind: isAudio ? "audio" : "image",
          mimeType:
            unwrapped.audioMessage?.mimetype ||
            unwrapped.imageMessage?.mimetype ||
            (isAudio ? "audio/ogg" : "image/jpeg"),
          base64: mediaBuffer.toString("base64"),
        };
      }
    } catch (mediaErr) {
      console.warn(
        `[GATEWAY MEDIA WARN] Falha ao baixar mídia do perfil '${profileId}':`,
        mediaErr.message,
      );
    }
  }

  const isFromMe = Boolean(msg.key.fromMe);
  const cleanPhone = (session.connectedNumber || "").replace(/\D/g, "");
  const cleanRemote = remoteJid.replace(/\D/g, "");
  const currentLid = (sock.user?.lid ? sock.user.lid.split(":")[0] : session.userLid || "").replace(
    /\D/g,
    "",
  );
  const last8User = cleanPhone.slice(-8);
  const last8Remote = cleanRemote.slice(-8);

  const resolvedPhone = isGroup
    ? resolveRealPhoneForMessage(session, msg, msg.key.participant || remoteJid)
    : resolveRealPhoneForMessage(session, msg, remoteJid);
  const last8Resolved = resolvedPhone.slice(-8);

  const isSelfChat =
    !isGroup &&
    isFromMe &&
    ((Boolean(cleanPhone) &&
      (remoteJid.includes(cleanPhone) ||
        cleanRemote.includes(cleanPhone) ||
        resolvedPhone === cleanPhone)) ||
      (Boolean(currentLid) &&
        (remoteJid.includes(currentLid) || cleanRemote.includes(currentLid))) ||
      (Boolean(last8User) &&
        ((Boolean(last8Remote) && last8User === last8Remote) ||
          (Boolean(last8Resolved) && last8User === last8Resolved))));

  console.log(
    `[GATEWAY MSG CHECK] perfil: ${profileId} | isGroup: ${isGroup} | fromMe: ${isFromMe} | isSelf: ${isSelfChat} | remote: ${remoteJid} | tel: ${resolvedPhone || "N/A"} | text: "${text.slice(0, 40)}"`,
  );

  // Anti-loop primeiro: eco fromMe de resposta recente do próprio bot (TTL 60s)
  if (isFromMe && antiEcho.hasRecentBotText(text)) {
    if (isGroup) {
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId} reason=recentBotText`,
      );
    }
    return;
  }

  const isHumanTakeover = !isGroup && isFromMe && !isSelfChat;
  antiEcho.markProcessedMsgId(msgId);

  const contactLid = remoteJid.includes("@lid")
    ? remoteJid.split("@")[0]?.split(":")[0]?.replace(/\D/g, "") || ""
    : "";
  const cachedContactName = resolvedPhone ? session.contacts.get(resolvedPhone)?.name : "";
  const pushName = isHumanTakeover
    ? cachedContactName || "Cliente"
    : msg.pushName || cachedContactName || (isSelfChat ? "Você" : "Cliente");
  if (msg.pushName && remoteJid.includes("@s.whatsapp.net") && !isFromMe) {
    mergeSessionContacts(session, [{ id: remoteJid, notify: msg.pushName }]);
  }
  if (!checkGatewayLicense()) {
    console.warn(
      "[GATEWAY LICENSE LOCKED] Instalação não licenciada — mensagem ignorada até ativação.",
    );
    return;
  }
  const groupInfo = isGroup
    ? await getGroupInfoCached(session, remoteJid)
    : { subject: "", participantsCount: null };

  if (isGroup) {
    console.log(
      `[GATEWAY GROUP INCOMING] Perfil: ${profileId} | Grupo: ${remoteJid} ("${groupInfo.subject || "?"}", ${groupInfo.participantsCount ?? "?"} part.) | fromMe: ${isFromMe} | Texto: "${text}"`,
    );
  } else if (isHumanTakeover) {
    console.log(
      `[GATEWAY HUMAN TAKEOVER] Perfil: ${profileId} | Para: ${remoteJid} | tel: ${resolvedPhone || "N/A"} | Texto: "${text.slice(0, 60)}"`,
    );
  } else {
    console.log(
      `[GATEWAY INCOMING] Perfil: ${profileId} | De: ${remoteJid} | tel: ${resolvedPhone || "N/A"} (${pushName}) | Texto: "${text}" | isSelf: ${isSelfChat}`,
    );
  }

  await postToNextWithRetry(
    NEXT_WEBHOOK_URL,
    {
      from: remoteJid,
      resolvedPhone: resolvedPhone || undefined,
      contactLid: contactLid || undefined,
      name: (isGroup && groupInfo.subject) || pushName,
      type: isAudio ? "audio" : isImage ? "image" : "text",
      text: text,
      message: { body: text },
      media: isHumanTakeover ? null : mediaPayload,
      id: msgId,
      source: "baileys_gateway",
      is_self_chat: isSelfChat,
      is_group: isGroup,
      human_takeover: isHumanTakeover,
      group_subject: groupInfo.subject || undefined,
      group_participants_count:
        typeof groupInfo.participantsCount === "number" ? groupInfo.participantsCount : undefined,
      from_me: isFromMe,
      sender_participant: msg.key.participant || "",
      phone_number_id: session.connectedNumber || "",
      phoneNumberId: session.connectedNumber || "",
      sessionId: profileId,
      profile: profileId,
    },
    `msg:${profileId}`,
    6,
  );
}

async function startSession(profileId) {
  if (isShuttingDown) return;
  const session = SESSIONS[profileId] || getOrCreateSession(profileId);
  if (!session || session.starting) return;
  if (
    session.status === "CONNECTING" &&
    session.connectingStartedAt &&
    Date.now() - session.connectingStartedAt < 45_000
  ) {
    return;
  }

  session.starting = true;
  session.status = "CONNECTING";
  session.connectingStartedAt = Date.now();
  session.receivedPendingNotifications = false;
  session.syncStuck = false;
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }

  if (session.sock) {
    try {
      session.sock.ev.removeAllListeners();
      session.sock.end();
    } catch (_e) {}
    session.sock = null;
  }

  if (!fs.existsSync(AUTH_BASE_DIR)) {
    fs.mkdirSync(AUTH_BASE_DIR, { recursive: true, mode: 0o700 });
  }
  if (!fs.existsSync(session.authDir)) {
    fs.mkdirSync(session.authDir, { recursive: true, mode: 0o700 });
  }

  try {
    const [{ state, saveCreds }, version] = await Promise.all([
      useMultiFileAuthState(session.authDir),
      getLatestWaVersion(),
    ]);

    if (isShuttingDown) return;

    if (state.creds?.me) {
      session.connectedNumber = state.creds.me.id
        ? state.creds.me.id.split(":")[0]
        : session.connectedNumber;
      session.userLid = state.creds.me.lid ? state.creds.me.lid.split(":")[0] : session.userLid;
    }

    const socketLogger = pino({ level: "warn" });
    const cachedKeys = makeCacheableSignalKeyStore(state.keys, socketLogger);
    session.signalKeys = cachedKeys;

    const sock = makeWASocket({
      auth: {
        creds: state.creds,
        keys: cachedKeys,
      },
      ...(version ? { version } : {}),
      logger: socketLogger,
      printQRInTerminal: false,
      browser: Browsers.macOS("Chrome"),
      keepAliveIntervalMs: 25_000,
      connectTimeoutMs: 30_000,
      retryRequestDelayMs: 500,
      maxMsgRetryCount: 5,
      msgRetryCounterCache: session.msgRetryCounterCache,
      syncFullHistory: false,
      markOnlineOnConnect: true,
      defaultQueryTimeoutMs: undefined,
      cachedGroupMetadata: async (jid) => {
        const cached = session.rawGroupMetaCache?.get(jid);
        if (cached) return cached;
        if (typeof session.sock?.groupMetadata !== "function") return undefined;
        try {
          const meta = await session.sock.groupMetadata(jid);
          if (meta) session.rawGroupMetaCache?.set(jid, meta);
          return meta;
        } catch {
          return undefined;
        }
      },
      getMessage: async (key) => rawMessages.get(key?.id),
    });

    session.sock = sock;

    if (typeof sock.ws?.on === "function") {
      sock.ws.on("CB:message", (node) => {
        const from = String(node?.attrs?.from || "");
        const recipient = String(node?.attrs?.recipient || "");
        const isGroupStanza = from.includes("@g.us") || recipient.includes("@g.us");
        const ownPhone = (session.connectedNumber || "").replace(/\D/g, "");
        const ownLid = (session.userLid || "").replace(/\D/g, "");
        const matchesOwn = (v) =>
          (ownPhone.length >= 8 && v.includes(ownPhone)) ||
          (ownLid.length >= 8 && v.includes(ownLid));
        const isSelfStanza = matchesOwn(from) || matchesOwn(recipient);
        if (!isGroupStanza && !isSelfStanza) return;
        const encTypes = Array.isArray(node?.content)
          ? node.content
              .filter((c) => c?.tag === "enc" || c?.tag === "plaintext")
              .map((c) => c?.attrs?.type || c?.tag)
              .join(",")
          : "";
        const tagLabel = isGroupStanza ? "RAW GROUP STANZA" : "RAW SELF STANZA";
        console.log(
          `[GATEWAY ${tagLabel}] profile=${profileId} from=${from} recipient=${recipient} participant=${node?.attrs?.participant || ""} id=${node?.attrs?.id || ""} offline=${node?.attrs?.offline || "0"} enc=${encTypes || "none"}`,
        );
      });
    }

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("contacts.upsert", (contacts) => {
      mergeSessionContacts(session, contacts);
    });

    sock.ev.on("contacts.update", (updates) => {
      mergeSessionContacts(session, updates);
    });

    sock.ev.on("messaging-history.set", (history) => {
      if (history?.contacts) mergeSessionContacts(session, history.contacts);
    });

    sock.ev.on("connection.update", async (update) => {
      if (session.sock !== sock) return;
      session.lastEventAt = Date.now();
      const { connection, lastDisconnect, qr, receivedPendingNotifications } = update;

      if (receivedPendingNotifications === true) {
        session.receivedPendingNotifications = true;
        session.syncStuck = false;
        session.needsQrRepair = false;
        session.syncStuckAutoReconnected = false;
        console.log(
          `✅ [GATEWAY SYNC OK] Perfil '${profileId}' concluiu fila offline e está recebendo mensagens em tempo real.`,
        );
      }

      if (qr) {
        session.consecutive405 = 0;
        session.receivedPendingNotifications = false;
        session.syncStuck = false;
        session.status = "SCAN_QR";
        session.qr = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
        console.log(
          `[QR_CODE_GERADO] Perfil '${session.apelido}' (${profileId}) pronto para escaneamento.`,
        );
      }

      if (connection === "close") {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reasonMsg = lastDisconnect?.error?.message || "";
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const shouldReconnect = !isShuttingDown && !isLoggedOut;

        session.consecutiveFailures = (session.consecutiveFailures || 0) + 1;
        if (statusCode === 405) {
          session.consecutive405 = (session.consecutive405 || 0) + 1;
        } else {
          session.consecutive405 = 0;
        }

        console.log(
          `[GATEWAY] Perfil '${profileId}' desconectado (código: ${statusCode}${reasonMsg ? `, motivo: ${reasonMsg}` : ""}). Reconectar: ${shouldReconnect}`,
        );
        session.status = "DISCONNECTED";
        session.statusSyncedToNext = false;
        session.connectingStartedAt = 0;
        session.connectedAt = 0;
        session.receivedPendingNotifications = false;
        session.syncStuck = false;
        session.qr = null;
        session.connectedNumber = null;

        if (!isShuttingDown) {
          postToNextWithRetry(
            `${NEXT_WEBHOOK_URL}/status`,
            { sessionId: profileId, status: "disconnected" },
            `status-close:${profileId}`,
            4,
          ).catch(() => {});
        }

        if (isShuttingDown) return;

        const shouldResetStaleAuth =
          isLoggedOut || (statusCode === 405 && session.consecutive405 >= 2);
        if (shouldResetStaleAuth) {
          console.log(
            `[GATEWAY] Perfil '${profileId}' limpando credenciais antigas (motivo: ${isLoggedOut ? "loggedOut" : "405 repetido"})...`,
          );
          try {
            cleanAuthDirPreservingContacts(session.authDir);
          } catch (_e) {}
          session.consecutive405 = 0;
          session.consecutiveFailures = 0;
          session.needsQrRepair = false;
          session.syncStuckAutoReconnected = false;
          if (!session.reconnectTimer) {
            session.reconnectTimer = setTimeout(() => {
              session.reconnectTimer = null;
              startSession(profileId);
            }, 2000);
          }
        } else if (shouldReconnect && !session.reconnectTimer) {
          const backoffMs = Math.min(
            20_000,
            Math.round(3_000 * 1.5 ** Math.min(session.consecutiveFailures - 1, 5)),
          );
          session.reconnectTimer = setTimeout(() => {
            session.reconnectTimer = null;
            startSession(profileId);
          }, backoffMs);
        }
      } else if (connection === "open") {
        session.consecutive405 = 0;
        session.consecutiveFailures = 0;
        session.status = "CONNECTED";
        session.statusSyncedToNext = false;
        session.connectingStartedAt = 0;
        session.connectedAt = Date.now();
        session.syncStuck = false;
        session.qr = null;
        session.connectedNumber = sock.user?.id
          ? sock.user.id.split(":")[0]
          : session.connectedNumber || "Conectado";
        session.userLid = sock.user?.lid ? sock.user.lid.split(":")[0] : session.userLid || null;
        session.lastConnected = new Date().toISOString();
        sock.sendPresenceUpdate("available").catch(() => {});
        console.log(
          `\n✅ [WHATSAPP CONECTADO] Perfil '${session.apelido}' (${profileId}): +${session.connectedNumber} (LID: ${session.userLid || "N/A"})`,
        );

        postToNextWithRetry(
          `${NEXT_WEBHOOK_URL}/status`,
          {
            sessionId: profileId,
            status: "connected",
            connectedNumber: session.connectedNumber,
            lastConnected: session.lastConnected,
          },
          `status-open:${profileId}`,
          6,
        )
          .then((ok) => {
            session.statusSyncedToNext = Boolean(ok);
          })
          .catch(() => {
            session.statusSyncedToNext = false;
          });
      }
    });

    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      session.lastEventAt = Date.now();
      if (type === "notify") {
        session.receivedPendingNotifications = true;
        session.syncStuck = false;
        session.needsQrRepair = false;
        session.syncStuckAutoReconnected = false;
      }
      console.log(
        `[GATEWAY UPSERT] profile: ${profileId}, type: ${type}, total: ${messages?.length}`,
      );

      for (const m of messages) {
        if (m.key?.id && m.message) {
          rawMessages.save(m.key, m.message);
        }
      }

      if (type !== "notify" && type !== "append") return;

      for (const msg of messages) {
        await handleIncomingMessage(session, sock, profileId, msg, type);
      }
    });

    sock.ev.on("messages.update", async (updates) => {
      for (const item of updates || []) {
        if (!item?.update?.message || !item?.key?.remoteJid || !item?.key?.id) continue;
        await handleIncomingMessage(
          session,
          sock,
          profileId,
          {
            key: item.key,
            message: item.update.message,
            messageTimestamp: item.update.messageTimestamp ?? Math.floor(Date.now() / 1000),
            pushName: item.update.pushName,
          },
          "notify",
        );
      }
    });
  } catch (err) {
    console.error(`[GATEWAY ERROR] Falha ao iniciar sessão '${profileId}':`, err.message);
    session.status = "DISCONNECTED";
    session.connectingStartedAt = 0;
    if (!isShuttingDown && !session.reconnectTimer) {
      session.reconnectTimer = setTimeout(() => {
        session.reconnectTimer = null;
        startSession(profileId);
      }, 4000);
    }
  } finally {
    session.starting = false;
  }
}

function startAllSessions() {
  if (fs.existsSync(AUTH_BASE_DIR)) {
    try {
      const dirs = fs.readdirSync(AUTH_BASE_DIR, { withFileTypes: true });
      for (const d of dirs) {
        if (d.isDirectory()) {
          const credsFile = path.join(AUTH_BASE_DIR, d.name, "creds.json");
          if (fs.existsSync(credsFile)) {
            const existing = SESSIONS[d.name];
            if (
              existing &&
              (existing.starting ||
                existing.reconnectTimer ||
                (existing.status === "CONNECTING" &&
                  existing.connectingStartedAt &&
                  Date.now() - existing.connectingStartedAt < 45_000) ||
                (existing.status === "CONNECTED" && isSocketOpen(existing.sock)))
            ) {
              continue;
            }
            console.log(`[GATEWAY] Retomando sessão salva para o workspace: ${d.name}`);
            startSession(d.name);
          }
        }
      }
    } catch (e) {
      console.error("[GATEWAY] Erro ao carregar sessões salvas:", e.message);
    }
  }
}

registerGatewayRoutes(app, {
  QRCode,
  PORT,
  NEXT_PORT,
  NEXT_WEBHOOK_URL,
  SESSIONS,
  getOrCreateSession,
  startSession,
  startAllSessions,
  requireGatewayAuth,
  isValidSessionId,
  isSafePublicHttpsUrl,
  escapeHtml,
  checkGatewayLicense,
  computeSessionSyncHealth,
  isSocketOpen,
  postToNextWithRetry,
  cleanAuthDirPreservingContacts,
  resolvePhoneFromLid,
  resolveCanonicalSendJid,
  antiEcho,
  rawMessages,
});

const WATCHDOG_INTERVAL_MS = 45_000;
const watchdogTimer = setInterval(() => {
  if (isShuttingDown) return;
  for (const [pid, s] of Object.entries(SESSIONS)) {
    if (
      s.starting ||
      s.reconnectTimer ||
      (s.status === "CONNECTING" &&
        s.connectingStartedAt &&
        Date.now() - s.connectingStartedAt < 45_000)
    ) {
      continue;
    }
    const wsOpen = isSocketOpen(s.sock);
    if (s.status === "CONNECTED" && s.sock && !wsOpen) {
      console.warn(
        `[GATEWAY WATCHDOG] Socket silenciosamente fechado para '${pid}' — reconectando...`,
      );
      s.status = "DISCONNECTED";
      s.statusSyncedToNext = false;
      s.connectingStartedAt = 0;
      s.connectedAt = 0;
      s.receivedPendingNotifications = false;
      startSession(pid);
    } else if (s.status === "CONNECTED" && wsOpen) {
      const health = computeSessionSyncHealth(s);
      if (health.syncStuck) {
        s.syncStuck = true;
        if (!s.syncStuckAutoReconnected) {
          s.syncStuckAutoReconnected = true;
          console.warn(
            `[GATEWAY WATCHDOG] Fila offline travada >35s em '${pid}' — tentando 1 reconexão limpa...`,
          );
          if (s.sock) {
            try {
              s.sock.ev.removeAllListeners();
              s.sock.ws?.close?.();
              s.sock.end(undefined);
            } catch {}
            s.sock = null;
          }
          s.status = "DISCONNECTED";
          s.connectingStartedAt = 0;
          s.connectedAt = 0;
          startSession(pid);
          continue;
        }
        if (!s.needsQrRepair) {
          s.needsQrRepair = true;
          console.warn(
            `[GATEWAY WATCHDOG] Fila offline continua travada em '${pid}' (needsQrRepair=true). Renove o QR Code no painel.`,
          );
        }
      }
      if (!s.statusSyncedToNext) {
        postToNextWithRetry(
          `${NEXT_WEBHOOK_URL}/status`,
          {
            sessionId: pid,
            status: "connected",
            connectedNumber: s.connectedNumber,
            lastConnected: s.lastConnected || new Date().toISOString(),
          },
          `watchdog-sync:${pid}`,
          2,
        )
          .then((ok) => {
            s.statusSyncedToNext = Boolean(ok);
          })
          .catch(() => {});
      }
    } else if (s.status === "DISCONNECTED" && fs.existsSync(path.join(s.authDir, "creds.json"))) {
      console.log(
        `[GATEWAY WATCHDOG] Retomando sessão desconectada '${pid}' com credenciais salvas...`,
      );
      startSession(pid);
    }
  }
}, WATCHDOG_INTERVAL_MS);
watchdogTimer.unref?.();

function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[GATEWAY] Encerramento gracioso (${signal})...`);
  clearInterval(watchdogTimer);
  for (const s of Object.values(SESSIONS)) {
    if (s.reconnectTimer) {
      clearTimeout(s.reconnectTimer);
      s.reconnectTimer = null;
    }
    if (s.sock) {
      try {
        s.sock.ev.removeAllListeners();
        s.sock.ws?.close?.();
        s.sock.end(undefined);
      } catch {}
      s.sock = null;
    }
  }
  setTimeout(() => process.exit(0), 250);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

app.listen(PORT, "127.0.0.1", () => {
  console.log(`[WHATSAPP GATEWAY] Multi-Sessão rodando na porta ${PORT}`);
  startAllSessions();
});
