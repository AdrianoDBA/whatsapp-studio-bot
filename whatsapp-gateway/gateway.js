/**
 * WhatsApp Multi-Profile Gateway (Baileys)
 * Allows concurrent independent connections for 4 test profiles:
 * - meu_numero
 * - esposa
 * - filho
 * - bot_estudio
 *
 * Each session has strict folder isolation and independent connection states.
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

const FALLBACK_WA_VERSION = [2, 3000, 1056491763];
let cachedWaVersion = null;
let cachedWaVersionAt = 0;

function readPersistedWaVersion() {
  try {
    const file = path.join(AUTH_BASE_DIR, "wa-version.json");
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(data?.version) && data.version.length === 3) {
        return data.version;
      }
    }
  } catch {}
  return null;
}

function writePersistedWaVersion(version) {
  try {
    if (!fs.existsSync(AUTH_BASE_DIR)) {
      fs.mkdirSync(AUTH_BASE_DIR, { recursive: true });
    }
    const file = path.join(AUTH_BASE_DIR, "wa-version.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ version, updatedAt: new Date().toISOString() }),
      "utf8",
    );
  } catch {}
}

async function getLatestWaVersion() {
  if (cachedWaVersion && Date.now() - cachedWaVersionAt < 6 * 60 * 60 * 1000) {
    return cachedWaVersion;
  }
  try {
    const res = await fetchLatestBaileysVersion();
    if (
      Array.isArray(res?.version) &&
      res.version.length === 3 &&
      res.isLatest !== false &&
      !res.error
    ) {
      cachedWaVersion = res.version;
      cachedWaVersionAt = Date.now();
      writePersistedWaVersion(cachedWaVersion);
      console.log(`[GATEWAY] Versão WhatsApp Web atualizada: ${cachedWaVersion.join(".")}`);
      return cachedWaVersion;
    }
    const errDetail =
      res?.error?.message || (res?.isLatest === false ? "isLatest=false" : "resposta incompleta");
    console.warn(
      `[GATEWAY] Aviso ao consultar versão WA (${errDetail}); usando última versão válida salva.`,
    );
  } catch (err) {
    console.warn(
      "[GATEWAY] Não foi possível consultar versão do WhatsApp Web:",
      err?.message || err,
    );
  }
  const fallback = cachedWaVersion || readPersistedWaVersion() || FALLBACK_WA_VERSION;
  cachedWaVersion = fallback;
  cachedWaVersionAt = Date.now() - (5 * 60 + 50) * 60 * 1000;
  return fallback;
}
const QRCode = require("qrcode");
const express = require("express");
const pino = require("pino");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");

const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAU276DHkWmObnhUfXwiuH/ZVRgvsVr3hhLg8E7fydV0k=
-----END PUBLIC KEY-----`;

let cachedGwMachineId = null;
function getGatewayMachineId() {
  if (cachedGwMachineId) return cachedGwMachineId;
  const parts = [];
  if (process.platform === "darwin") {
    try {
      const out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
        encoding: "utf8",
        timeout: 2000,
      });
      const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (m?.[1]) parts.push(`mac:${m[1].trim()}`);
    } catch {}
  } else if (process.platform === "linux") {
    for (const p of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      if (fs.existsSync(p)) {
        const id = fs.readFileSync(p, "utf8").trim();
        if (id) {
          parts.push(`linux:${id}`);
          break;
        }
      }
    }
  }
  if (parts.length === 0) parts.push(`${os.platform()}|${os.arch()}|${os.hostname()}`);
  const h = crypto
    .createHash("sha256")
    .update(`atendeai-machine-v1:${parts.join("|")}`)
    .digest("hex")
    .slice(0, 12)
    .toUpperCase();
  cachedGwMachineId = `ATD-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}`;
  return cachedGwMachineId;
}

function checkGatewayLicense() {
  const envLicFile = (process.env.ATENDEAI_LICENSE_FILE || "").trim();
  const licPath = envLicFile
    ? path.resolve(envLicFile)
    : path.join(__dirname, "..", ".atendeai-license.json");
  let token = (process.env.ATENDEAI_LICENSE_KEY || "").trim();
  if (!token && fs.existsSync(licPath)) {
    try {
      token = String(JSON.parse(fs.readFileSync(licPath, "utf8")).key || "").trim();
    } catch {}
  }
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "ATD1") return false;
  try {
    const pub = crypto.createPublicKey(LICENSE_PUBLIC_KEY_PEM);
    const okSig = crypto.verify(
      null,
      Buffer.from(parts[1], "utf8"),
      pub,
      Buffer.from(parts[2], "base64url"),
    );
    if (!okSig) return false;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const machineId = getGatewayMachineId();
    if (payload.machineId !== "*" && payload.machineId.toUpperCase() !== machineId) return false;
    if (payload.expiresAt && Date.parse(payload.expiresAt) < Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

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
const APP_SECRET = process.env.APP_SECRET || "studio_bot_app_secret_2026";
const GATEWAY_AUTH_SECRET = crypto
  .createHmac("sha256", process.env.WHATSAPP_GATEWAY_SECRET || APP_SECRET)
  .update("atendeai-gateway-v1")
  .digest("hex");
const AUTH_BASE_DIR =
  process.env.AUTH_DIR ||
  (fs.existsSync("/data") ? "/data/auth_session" : path.join(__dirname, "auth_session"));
const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function isValidSessionId(raw) {
  if (typeof raw !== "string" || !SESSION_ID_RE.test(raw)) return false;
  const resolvedBase = path.resolve(AUTH_BASE_DIR);
  const resolvedDir = path.resolve(resolvedBase, raw);
  return resolvedDir.startsWith(`${resolvedBase}${path.sep}`);
}

function timingSafeSecretEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

function requireGatewayAuth(req, res, next) {
  const provided = String(req.headers["x-gateway-secret"] || "");
  if (!provided || !timingSafeSecretEqual(provided, GATEWAY_AUTH_SECRET)) {
    return res.status(401).json({ ok: false, error: "Unauthorized gateway request" });
  }
  return next();
}

function isSafePublicHttpsUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol !== "https:") return false;
    const h = parsed.hostname.toLowerCase();
    if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return false;
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return false;
    if (/^169\.254\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(h)) return false;
    if (/^0\./.test(h) || h === "0.0.0.0" || h === "::1" || h === "[::1]") return false;
    const m172 = h.match(/^172\.(\d+)\./);
    if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return false;
    if (h.includes(":")) return false;
    return true;
  } catch {
    return false;
  }
}

function escapeHtml(raw) {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cleanAuthDirPreservingContacts(authDir) {
  if (!authDir || !fs.existsSync(authDir)) return;
  for (const entry of fs.readdirSync(authDir)) {
    if (entry === "contacts-cache.json") continue;
    fs.rmSync(path.join(authDir, entry), { recursive: true, force: true });
  }
}

function computeSessionSyncHealth(session) {
  if (!session) {
    return {
      receivedPendingNotifications: false,
      syncStuck: false,
      needsQrRepair: false,
      decryptFailures: 0,
      connectedAt: 0,
      lastEventAt: 0,
    };
  }
  const syncStuck =
    session.status === "CONNECTED" &&
    !session.receivedPendingNotifications &&
    session.connectedAt > 0 &&
    Date.now() - session.connectedAt > 35_000;
  return {
    receivedPendingNotifications: Boolean(session.receivedPendingNotifications),
    syncStuck: Boolean(syncStuck || session.syncStuck),
    needsQrRepair: Boolean(session.needsQrRepair),
    decryptFailures: session.decryptFailures || 0,
    connectedAt: session.connectedAt || 0,
    lastEventAt: session.lastEventAt || 0,
  };
}

// Process error guards to prevent crash from unexpected disconnects
process.on("uncaughtException", (err) => {
  console.error("[GATEWAY UNCAUGHT EXCEPTION]", err.message);
});

process.on("unhandledRejection", (reason) => {
  console.error("[GATEWAY UNHANDLED REJECTION]", reason);
});

// Track message IDs and recent bot texts (with 60s TTL) so we never loop on our own replies
const botSentMsgIds = new Set();
const processedMsgIds = new Set();
const recentBotTexts = new Map();
const RECENT_BOT_TEXT_TTL_MS = 60_000;
let isShuttingDown = false;

function trackBotSentMsgId(id) {
  if (!id) return;
  botSentMsgIds.add(id);
  if (botSentMsgIds.size > 2000) {
    const oldest = botSentMsgIds.values().next().value;
    botSentMsgIds.delete(oldest);
  }
}

function createSimpleCache(ttlMs = 300_000, maxSize = 2000) {
  const store = new Map();
  return {
    get(key) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (Date.now() > entry.expiresAt) {
        store.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      if (store.size > maxSize) {
        const oldest = store.keys().next().value;
        store.delete(oldest);
      }
    },
    del(key) {
      store.delete(key);
    },
    flushAll() {
      store.clear();
    },
  };
}

function rememberBotText(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return;
  const now = Date.now();
  recentBotTexts.set(clean, now + RECENT_BOT_TEXT_TTL_MS);
  if (recentBotTexts.size > 500) {
    for (const [k, exp] of recentBotTexts.entries()) {
      if (exp <= now || recentBotTexts.size > 500) {
        recentBotTexts.delete(k);
      }
      if (recentBotTexts.size <= 400) break;
    }
  }
}

function hasRecentBotText(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return false;
  const exp = recentBotTexts.get(clean);
  if (!exp) return false;
  if (Date.now() > exp) {
    recentBotTexts.delete(clean);
    return false;
  }
  return true;
}

function isSocketOpen(sock) {
  if (!sock) return false;
  const ws = sock.ws;
  if (!ws) return false;
  return ws.isOpen === true || ws.readyState === 1;
}

async function postToNextWithRetry(url, payloadObj, label, maxAttempts = 6) {
  const bodyStr = JSON.stringify(payloadObj);
  const sig = `sha256=${crypto.createHmac("sha256", APP_SECRET).update(bodyStr).digest("hex")}`;
  const retryDelaysMs = [500, 1000, 2000, 3000, 5000];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (isShuttingDown) return false;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Hub-Signature-256": sig,
        },
        body: bodyStr,
        signal: AbortSignal.timeout(15_000),
      });

      if (res.ok) {
        return true;
      }

      const errSnippet = await res.text().catch(() => "");
      const retriable = res.status >= 500 || res.status === 429;
      console.error(
        `[GATEWAY WEBHOOK ERROR] (${label}) tentativa ${attempt}/${maxAttempts} HTTP ${res.status}: ${errSnippet.slice(0, 160)}`,
      );
      if (!retriable) {
        return false;
      }
    } catch (err) {
      console.error(
        `[GATEWAY WEBHOOK ERROR] (${label}) tentativa ${attempt}/${maxAttempts} falhou: ${err?.message || err}`,
      );
    }

    if (attempt < maxAttempts) {
      const delay = retryDelaysMs[attempt - 1] ?? 5000;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return false;
}

// In-Memory Message Store required by Baileys to answer encryption retry receipts
const rawMessageStore = new Map();

function saveToRawMessageStore(key, message) {
  if (!key?.id || !message) return;
  rawMessageStore.set(key.id, message);
  if (rawMessageStore.size > 2000) {
    const oldestKey = rawMessageStore.keys().next().value;
    rawMessageStore.delete(oldestKey);
  }
}

function unwrapMessageContent(m) {
  if (!m) return null;
  if (m.deviceSentMessage?.message) return unwrapMessageContent(m.deviceSentMessage.message);
  if (m.ephemeralMessage?.message) return unwrapMessageContent(m.ephemeralMessage.message);
  if (m.viewOnceMessage?.message) return unwrapMessageContent(m.viewOnceMessage.message);
  if (m.viewOnceMessageV2?.message) return unwrapMessageContent(m.viewOnceMessageV2.message);
  if (m.viewOnceMessageV2Extension?.message)
    return unwrapMessageContent(m.viewOnceMessageV2Extension.message);
  if (m.documentWithCaptionMessage?.message)
    return unwrapMessageContent(m.documentWithCaptionMessage.message);
  if (m.editedMessage?.message) return unwrapMessageContent(m.editedMessage.message);
  if (m.protocolMessage?.editedMessage)
    return unwrapMessageContent(m.protocolMessage.editedMessage);
  if (m.associatedChildMessage?.message)
    return unwrapMessageContent(m.associatedChildMessage.message);
  if (m.botInvokeMessage?.message) return unwrapMessageContent(m.botInvokeMessage.message);
  if (m.groupStatusMessage?.message) return unwrapMessageContent(m.groupStatusMessage.message);
  if (m.groupStatusMessageV2?.message) return unwrapMessageContent(m.groupStatusMessageV2.message);
  return m;
}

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

function resolvePhoneFromLid(session, lidRaw) {
  if (!session || !lidRaw) return "";
  const lidDigits = String(lidRaw).split("@")[0]?.split(":")[0]?.replace(/\D/g, "") || "";
  if (!lidDigits) return "";
  const cached = session.lidToPhone?.get(lidDigits);
  if (cached) return cached;
  try {
    const revFile = path.join(session.authDir, `lid-mapping-${lidDigits}_reverse.json`);
    if (fs.existsSync(revFile)) {
      const parsed = JSON.parse(fs.readFileSync(revFile, "utf8"));
      const digits = String(parsed || "").replace(/\D/g, "");
      if (digits.length >= 8) {
        session.lidToPhone?.set(lidDigits, digits);
        return digits;
      }
    }
  } catch {}
  return "";
}

function resolveRealPhoneForMessage(session, msg, remoteJid) {
  const candidates = [remoteJid, msg?.key?.remoteJidAlt, msg?.key?.senderPn];
  for (const cand of candidates) {
    if (typeof cand === "string" && cand.includes("@s.whatsapp.net")) {
      const phone = cand.split("@")[0]?.split(":")[0]?.replace(/\D/g, "") || "";
      if (phone.length >= 8) {
        if (typeof remoteJid === "string" && remoteJid.includes("@lid")) {
          const lidDigits = remoteJid.split("@")[0]?.split(":")[0]?.replace(/\D/g, "") || "";
          if (lidDigits) session?.lidToPhone?.set(lidDigits, phone);
        }
        return phone;
      }
    }
  }
  if (typeof remoteJid === "string" && remoteJid.includes("@lid")) {
    return resolvePhoneFromLid(session, remoteJid);
  }
  return "";
}

async function resolveCanonicalSendJid(session, rawTo) {
  const input = String(rawTo || "").trim();
  if (!input) return "";
  if (input.includes("@")) {
    return input.replace(/:[^@]+@/, "@");
  }

  let digits = input.replace(/\D/g, "");
  if (!digits) return "";

  const mappedFromLid = resolvePhoneFromLid(session, digits);
  if (mappedFromLid) {
    digits = mappedFromLid;
  }

  const ownPhone = (session.connectedNumber || "").replace(/\D/g, "");
  if (
    ownPhone.length >= 10 &&
    digits.length >= 10 &&
    (digits === ownPhone ||
      (digits.startsWith("55") &&
        ownPhone.startsWith("55") &&
        digits.slice(0, 4) === ownPhone.slice(0, 4) &&
        digits.slice(-8) === ownPhone.slice(-8)))
  ) {
    return `${ownPhone}@s.whatsapp.net`;
  }

  const cacheHit = session.resolvedJidCache?.get(digits);
  if (cacheHit && Date.now() < cacheHit.expiresAt) {
    return cacheHit.jid;
  }

  const candidates = [digits];
  if (digits.startsWith("55")) {
    if (digits.length === 13 && digits[4] === "9") {
      candidates.push(digits.slice(0, 4) + digits.slice(5));
    } else if (digits.length === 12) {
      candidates.push(`${digits.slice(0, 4)}9${digits.slice(4)}`);
    }
  }

  if (typeof session.sock?.onWhatsApp === "function") {
    try {
      const results = await session.sock.onWhatsApp(...candidates);
      const found = Array.isArray(results) ? results.find((r) => r?.exists && r?.jid) : null;
      if (found?.jid) {
        const canonical = String(found.jid).replace(/:[^@]+@/, "@");
        session.resolvedJidCache?.set(digits, {
          jid: canonical,
          expiresAt: Date.now() + 3_600_000,
        });
        return canonical;
      }
    } catch {
      // Fallback to raw digits JID below
    }
  }

  return `${digits}@s.whatsapp.net`;
}

async function getGroupInfoCached(session, groupJid) {
  if (!session || !groupJid?.includes("@g.us")) {
    return { subject: "", participantsCount: null };
  }
  const hit = session.groupMetaCache?.get(groupJid);
  if (hit && Date.now() < hit.expiresAt) {
    return hit.info;
  }
  if (typeof session.sock?.groupMetadata === "function") {
    try {
      const meta = await session.sock.groupMetadata(groupJid);
      const info = {
        subject: String(meta?.subject || ""),
        participantsCount: Array.isArray(meta?.participants) ? meta.participants.length : null,
      };
      session.groupMetaCache?.set(groupJid, { info, expiresAt: Date.now() + 300_000 });
      return info;
    } catch {
      // Ignore transient group metadata error
    }
  }
  return { subject: "", participantsCount: null };
}

function mergeSessionContacts(session, rawContacts) {
  if (!session || !Array.isArray(rawContacts) || rawContacts.length === 0) return;
  let changed = false;
  for (const c of rawContacts) {
    const jid = String(c?.id || c?.jid || "");
    if (!jid || jid.includes("@g.us") || jid.includes("broadcast")) continue;
    const rawDigits = jid.split("@")[0]?.split(":")[0]?.replace(/\D/g, "") || "";
    if (jid.includes("@lid")) {
      const altPhone = String(c?.phoneNumber || c?.pn || "").replace(/\D/g, "");
      if (rawDigits && altPhone.length >= 8) {
        session.lidToPhone?.set(rawDigits, altPhone);
      }
      continue;
    }
    const phone = rawDigits;
    if (phone.length < 8) continue;
    const lidStr = String(c?.lid || "");
    const lidDigits = lidStr.split("@")[0]?.split(":")[0]?.replace(/\D/g, "") || "";
    if (lidDigits) {
      session.lidToPhone?.set(lidDigits, phone);
    }
    const name = String(c?.name || c?.verifiedName || c?.notify || "").trim();
    const prev = session.contacts.get(phone);
    if (!prev || (name && prev.name !== name)) {
      session.contacts.set(phone, {
        phone,
        name: name || prev?.name || `+${phone}`,
        notify: String(c?.notify || prev?.notify || "").trim() || undefined,
      });
      changed = true;
    }
  }
  if (changed) {
    try {
      const contactsFile = path.join(session.authDir, "contacts-cache.json");
      fs.writeFileSync(contactsFile, JSON.stringify(Array.from(session.contacts.values())), "utf8");
    } catch {}
  }
}

async function clearCorruptedSignalSessionsForSender(session, rawJid) {
  if (!session?.authDir || !rawJid) return 0;
  const userDigits = String(rawJid).split("@")[0]?.split(":")[0]?.replace(/\D/g, "") || "";
  if (userDigits.length < 6) return 0;

  const lastAt = session.lastSessionResetAt?.get(userDigits) || 0;
  if (Date.now() - lastAt < 30_000) return 0;
  session.lastSessionResetAt?.set(userDigits, Date.now());

  let removed = 0;
  const sessionDeletes = {};
  try {
    if (fs.existsSync(session.authDir)) {
      const files = fs.readdirSync(session.authDir);
      for (const file of files) {
        if (
          (file.startsWith(`session-${userDigits}_`) ||
            file.startsWith(`session-${userDigits}.`)) &&
          file.endsWith(".json")
        ) {
          const keyId = file.slice("session-".length, -".json".length);
          if (keyId) sessionDeletes[keyId] = null;
          fs.rmSync(path.join(session.authDir, file), { force: true });
          removed += 1;
        }
      }
    }
    if (Object.keys(sessionDeletes).length > 0 && typeof session.signalKeys?.set === "function") {
      await session.signalKeys.set({ session: sessionDeletes }).catch(() => {});
    }
    if (removed > 0) {
      console.warn(
        `[GATEWAY E2E SELF-HEAL] Limpando sessões Signal corrompidas (${removed} arquivo(s)) para ${rawJid}`,
      );
    }
  } catch (err) {
    console.warn(`[GATEWAY E2E SELF-HEAL WARN] Falha ao limpar sessão ${rawJid}:`, err?.message);
  }
  return removed;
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
        `[GATEWAY DECRYPT FAIL] profile=${profileId} remote=${remoteJid} participant=${msg?.key?.participant || ""} id=${msgId || "?"} fromMe=${Boolean(msg?.key?.fromMe)} reason=${stubReason || "ciphertext"}`,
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

  if (botSentMsgIds.has(msgId)) {
    if (isGroup) {
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId} reason=botSentMsgIds`,
      );
    }
    return;
  }

  if (processedMsgIds.has(msgId)) {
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
        `[GATEWAY SKIP STALE APPEND] perfil: ${profileId} | remote: ${remoteJid} | idade: ${ageSec}s`,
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

  // Auto-conversa (quando o dono do bot conversa com ele mesmo no WhatsApp para testar)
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
  // nunca deve ser tratado como interação manual humana ou auto-conversa.
  if (isFromMe && hasRecentBotText(text)) {
    if (isGroup) {
      console.log(
        `[GATEWAY GROUP SKIP] profile=${profileId} remote=${remoteJid} id=${msgId} reason=recentBotText`,
      );
    }
    return;
  }

  // Mensagem enviada manualmente pelo dono no celular / WhatsApp Web para um contato individual:
  // encaminha ao Next.js com human_takeover=true para registrar na Inbox e pausar o bot na conversa.
  const isHumanTakeover = !isGroup && isFromMe && !isSelfChat;

  processedMsgIds.add(msgId);
  if (processedMsgIds.size > 2000) {
    const oldest = processedMsgIds.values().next().value;
    processedMsgIds.delete(oldest);
  }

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
  const session = SESSIONS[profileId] || getOrCreateSession(sessionIdOrProfile(profileId));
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
      getMessage: async (key) => {
        if (!key?.id) return undefined;
        return rawMessageStore.get(key.id);
      },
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
          saveToRawMessageStore(m.key, m.message);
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

function sessionIdOrProfile(profileId) {
  return profileId;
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

// REST Endpoints
app.get("/", (_req, res) => {
  const all = Object.values(SESSIONS);
  const connectedCount = all.filter((s) => s.status === "CONNECTED" && isSocketOpen(s.sock)).length;
  const anyStuck = all.some((s) => {
    const h = computeSessionSyncHealth(s);
    return h.syncStuck || h.needsQrRepair;
  });
  const panelUrl = `http://localhost:${encodeURIComponent(NEXT_PORT)}`;
  const statusText = anyStuck
    ? "Atenção: uma sessão está com fila offline travada (use Renovar QR Code no painel)."
    : connectedCount > 0
      ? `Gateway ativo — ${connectedCount} conexão(ões) WhatsApp online.`
      : "Gateway ativo — aguardando leitura do QR Code no painel.";

  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
  res
    .status(200)
    .type("html")
    .send(`<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Gateway WhatsApp — AtendeAI</title>
  <style>
    body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0b1220;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px}
    .card{max-width:480px;width:100%;background:#111b2e;border:1px solid #23324d;border-radius:14px;padding:28px;box-shadow:0 12px 32px rgba(0,0,0,.35)}
    h1{margin:0 0 8px;font-size:20px;color:#fff}
    p{margin:0 0 18px;font-size:14px;line-height:1.5;color:#94a3b8}
    .pill{display:inline-block;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:600;margin-bottom:18px;background:${anyStuck ? "#422006" : "#064e3b"};color:${anyStuck ? "#fbbf24" : "#34d399"}}
    .btn{display:inline-block;background:#10b981;color:#042f2e;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px}
    .meta{margin-top:16px;font-size:12px;color:#64748b}
  </style>
</head>
<body>
  <div class="card">
    <h1>Gateway WhatsApp AtendeAI</h1>
    <div class="pill">${escapeHtml(statusText)}</div>
    <p>Este serviço interno (porta ${escapeHtml(PORT)}) conecta o WhatsApp em segundo plano. Para ler o QR Code, ver conversas ou configurar agentes, acesse o Painel Principal:</p>
    <a class="btn" href="${escapeHtml(panelUrl)}">Abrir Painel AtendeAI</a>
    <div class="meta">Sessões ativas: ${escapeHtml(connectedCount)} / ${escapeHtml(all.length)}</div>
  </div>
</body>
</html>`);
});

app.get("/profiles", requireGatewayAuth, (_req, res) => {
  const result = {};
  for (const [pid, s] of Object.entries(SESSIONS)) {
    const syncHealth = computeSessionSyncHealth(s);
    result[pid] = {
      id: s.id,
      apelido: s.apelido,
      status: s.status,
      wsOpen: isSocketOpen(s.sock),
      qr: s.qr,
      connectedNumber: s.connectedNumber,
      lastConnected: s.lastConnected,
      ...syncHealth,
    };
  }
  res.json({ ok: true, profiles: result });
});

app.get("/profiles/:profile/status", requireGatewayAuth, (req, res) => {
  const pid = req.params.profile;
  if (!isValidSessionId(pid)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const s = SESSIONS[pid];
  if (!s) {
    return res.status(404).json({ ok: false, error: "Perfil não encontrado" });
  }
  const syncHealth = computeSessionSyncHealth(s);
  res.json({
    ok: true,
    id: s.id,
    apelido: s.apelido,
    status: s.status,
    wsOpen: isSocketOpen(s.sock),
    qr: s.qr,
    connectedNumber: s.connectedNumber,
    lastConnected: s.lastConnected,
    ...syncHealth,
  });
});

// Public aggregate health probe (no PII, phone numbers, session IDs, or QR codes exposed)
app.get("/status", (_req, res) => {
  const all = Object.values(SESSIONS);
  const connectedCount = all.filter((s) => s.status === "CONNECTED" && isSocketOpen(s.sock)).length;
  const anyWsOpen = all.some((s) => isSocketOpen(s.sock));
  const anySyncStuck = all.some((s) => computeSessionSyncHealth(s).syncStuck);
  const anyNeedsQrRepair = all.some((s) => computeSessionSyncHealth(s).needsQrRepair);
  res.json({
    ok: true,
    status: connectedCount > 0 ? "CONNECTED" : "READY",
    connectedCount,
    totalSessions: all.length,
    anyWsOpen,
    anySyncStuck,
    anyNeedsQrRepair,
  });
});

app.post("/health-sync", requireGatewayAuth, async (_req, res) => {
  startAllSessions();
  const synced = [];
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
    if (s.status === "CONNECTED" && !wsOpen) {
      console.warn(`[GATEWAY HEALTH-SYNC] Socket fechado para '${pid}' — reconectando...`);
      s.status = "DISCONNECTED";
      s.connectingStartedAt = 0;
      startSession(pid);
    } else if (s.status === "CONNECTED" && wsOpen) {
      const ok = await postToNextWithRetry(
        `${NEXT_WEBHOOK_URL}/status`,
        {
          sessionId: pid,
          status: "connected",
          connectedNumber: s.connectedNumber,
          lastConnected: s.lastConnected || new Date().toISOString(),
        },
        `health-sync:${pid}`,
        3,
      );
      s.statusSyncedToNext = Boolean(ok);
      synced.push(pid);
    }
  }
  res.json({ ok: true, synced });
});

app.get("/generate-qr", requireGatewayAuth, async (req, res) => {
  try {
    const text = req.query.text || "https://localhost:5005/conectar";
    const dataUrl = await QRCode.toDataURL(text, {
      width: 320,
      margin: 2,
      color: { dark: "#111b21", light: "#ffffff" },
    });
    res.json({ qr: dataUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/send", requireGatewayAuth, async (req, res) => {
  const { to, text, buttons, imageUrl, caption, profile } = req.body;

  // Determine which profile session to use
  let activeSession = null;
  if (profile && SESSIONS[profile] && SESSIONS[profile].status === "CONNECTED") {
    activeSession = SESSIONS[profile];
  } else {
    // Pick first connected session or bot_estudio or meu_numero
    for (const pid of ["bot_estudio", "meu_numero", "esposa", "filho"]) {
      if (SESSIONS[pid]?.status === "CONNECTED") {
        activeSession = SESSIONS[pid];
        break;
      }
    }
  }

  if (!activeSession?.sock || activeSession.status !== "CONNECTED") {
    return res.status(400).json({ error: "Nenhum WhatsApp conectado via QR Code no momento" });
  }

  let jid = to;
  if (!jid.includes("@")) {
    const cleanPhone = to.replace(/\D/g, "");
    jid = `${cleanPhone}@s.whatsapp.net`;
  } else {
    jid = jid.replace(/:[^@]+@/, "@");
  }

  if (imageUrl && !isSafePublicHttpsUrl(imageUrl)) {
    return res.status(400).json({ error: "imageUrl precisa usar HTTPS público válido." });
  }

  try {
    let sentMsg = null;
    if (imageUrl) {
      if (caption) rememberBotText(caption);
      sentMsg = await activeSession.sock.sendMessage(jid, {
        image: { url: imageUrl },
        caption: caption || "",
      });
      console.log(
        `[GATEWAY OUTGOING IMAGE] Foto enviada pelo perfil '${activeSession.id}' para ${jid}: ${imageUrl}`,
      );
    } else {
      let fullText = text || "";
      if (buttons && buttons.length > 0) {
        fullText += `\n\n${buttons.map((b, i) => `👉 *${i + 1}. ${b.title || b}*`).join("\n")}`;
      }

      if (fullText.trim()) {
        rememberBotText(fullText);
      }

      sentMsg = await activeSession.sock.sendMessage(jid, { text: fullText });
      console.log(
        `[GATEWAY OUTGOING TEXT] Mensagem enviada pelo perfil '${activeSession.id}' para ${jid}`,
      );
    }

    if (sentMsg?.key?.id) {
      trackBotSentMsgId(sentMsg.key.id);
      processedMsgIds.add(sentMsg.key.id);
      if (sentMsg.message) {
        saveToRawMessageStore(sentMsg.key, sentMsg.message);
      }
    }

    res.json({ status: "ok", profile: activeSession.id });
  } catch (err) {
    console.error(`[GATEWAY SEND ERROR] Perfil '${activeSession.id}': ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

app.post("/profiles/:profile/disconnect", requireGatewayAuth, (req, res) => {
  const pid = req.params.profile;
  if (!isValidSessionId(pid)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const s = SESSIONS[pid];
  if (!s) {
    return res.status(404).json({ ok: false, error: "Perfil não encontrado" });
  }

  try {
    s.status = "DISCONNECTED";
    s.qr = null;
    s.connectedNumber = null;
    s.connectedAt = 0;
    s.receivedPendingNotifications = false;
    s.syncStuck = false;
    s.needsQrRepair = false;
    s.syncStuckAutoReconnected = false;
    s.decryptFailures = 0;
    if (s.sock) {
      try {
        s.sock.ev.removeAllListeners();
        s.sock.end();
      } catch (_e) {}
      s.sock = null;
    }
    cleanAuthDirPreservingContacts(s.authDir);
    setTimeout(() => startSession(pid), 800);
    res.json({ ok: true, status: "ok", message: `Perfil '${s.apelido}' desconectado com sucesso` });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/profiles/:profile/reconnect", requireGatewayAuth, (req, res) => {
  const pid = req.params.profile;
  if (!isValidSessionId(pid)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const s = SESSIONS[pid];
  if (!s) {
    return res.status(404).json({ ok: false, error: "Perfil não encontrado" });
  }

  s.status = "DISCONNECTED";
  s.qr = null;
  setTimeout(() => startSession(pid), 500);
  res.json({ ok: true, message: `Reconexão do perfil '${s.apelido}' iniciada.` });
});

// Dynamic Multi-Tenant Session Management
app.post("/session/:id/reconnect", requireGatewayAuth, (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId] || getOrCreateSession(sessionId);
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  if (session.sock) {
    try {
      session.sock.ev.removeAllListeners();
      session.sock.ws?.close?.();
      session.sock.end(undefined);
    } catch {}
    session.sock = null;
  }
  session.starting = false;
  session.status = "DISCONNECTED";
  session.connectingStartedAt = 0;
  session.connectedAt = 0;
  session.receivedPendingNotifications = false;
  session.syncStuck = false;
  session.qr = null;
  setTimeout(() => startSession(sessionId), 300);
  res.json({ ok: true, message: `Reconexão da sessão '${sessionId}' iniciada.` });
});

app.post("/session/:id/reset-e2e-sessions", requireGatewayAuth, (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId] || getOrCreateSession(sessionId);
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  if (session.sock) {
    try {
      session.sock.ev.removeAllListeners();
      session.sock.ws?.close?.();
      session.sock.end(undefined);
    } catch {}
    session.sock = null;
  }
  session.signalKeys = null;
  session.starting = false;
  session.status = "DISCONNECTED";
  session.statusSyncedToNext = false;
  session.connectingStartedAt = 0;

  let removed = 0;
  try {
    if (fs.existsSync(session.authDir)) {
      for (const file of fs.readdirSync(session.authDir)) {
        if (file.startsWith("session-") && file.endsWith(".json")) {
          fs.rmSync(path.join(session.authDir, file), { force: true });
          removed += 1;
        }
      }
    }
  } catch (err) {
    console.warn(`[GATEWAY RESET E2E WARN] Perfil '${sessionId}':`, err?.message);
  }

  console.log(
    `[GATEWAY RESET E2E] Perfil '${sessionId}': ${removed} sessão(ões) Signal removida(s) mantendo creds.json.`,
  );
  setTimeout(() => startSession(sessionId), 300);
  res.json({ ok: true, removed });
});

app.get("/session/:id/contacts", requireGatewayAuth, (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId] || getOrCreateSession(sessionId);
  const contacts = Array.from(session.contacts.values()).sort((a, b) =>
    String(a.name || "").localeCompare(String(b.name || ""), "pt-BR"),
  );
  res.json({ ok: true, total: contacts.length, contacts });
});

app.get("/session/:id/groups", requireGatewayAuth, async (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId];
  if (!session?.sock || session.status !== "CONNECTED") {
    return res.status(200).json({
      ok: false,
      error: "Sessão do WhatsApp ainda não está conectada.",
      groups: [],
    });
  }
  try {
    const raw = await session.sock.groupFetchAllParticipating();
    const groups = Object.values(raw || {})
      .map((g) => ({
        id: String(g.id),
        subject: String(g.subject || "Grupo sem nome"),
        participantsCount: Array.isArray(g.participants) ? g.participants.length : 0,
        creation: g.creation ? Number(g.creation) : null,
      }))
      .sort((a, b) => a.subject.localeCompare(b.subject, "pt-BR"));
    return res.json({ ok: true, total: groups.length, groups });
  } catch (err) {
    console.warn(`[GATEWAY GROUPS WARN] Perfil '${sessionId}':`, err.message);
    return res.status(200).json({
      ok: false,
      error: "Não foi possível listar os grupos do WhatsApp agora.",
      groups: [],
    });
  }
});

app.get("/session/:id/resolve-lid/:lid", requireGatewayAuth, (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId] || getOrCreateSession(sessionId);
  const lid = String(req.params.lid || "").trim();
  const phone = resolvePhoneFromLid(session, lid);
  res.json({ ok: true, lid, phone: phone || null });
});

app.get("/session/:id/qr", requireGatewayAuth, async (req, res) => {
  if (!checkGatewayLicense()) {
    return res.status(403).json({
      status: "locked",
      connected: false,
      error: "Sistema aguardando chave de ativação neste computador (/ativar).",
    });
  }
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = getOrCreateSession(sessionId);

  if (session.status === "CONNECTED") {
    return res.json({
      status: "connected",
      connected: true,
      connectedNumber: session.connectedNumber,
    });
  }

  if (!session.sock) {
    startSession(sessionId);
  }

  // Se já tiver QR pronto
  if (session.qr) {
    return res.json({ status: "qr_ready", connected: false, qr: session.qr });
  }

  // Espera até 12 segundos para o QR code ser gerado pelo Baileys
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (session.qr) {
      return res.json({ status: "qr_ready", connected: false, qr: session.qr });
    }
    if (session.status === "CONNECTED") {
      return res.json({
        status: "connected",
        connected: true,
        connectedNumber: session.connectedNumber,
      });
    }
  }

  res.json({ status: session.status, connected: session.status === "CONNECTED", qr: session.qr });
});

app.get("/session/:id/status", requireGatewayAuth, (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId];
  if (!session) {
    return res.json({
      ok: true,
      status: "disconnected",
      connected: false,
      wsOpen: false,
      receivedPendingNotifications: false,
      syncStuck: false,
      needsQrRepair: false,
      decryptFailures: 0,
      connectedAt: 0,
      lastEventAt: 0,
    });
  }
  const syncHealth = computeSessionSyncHealth(session);
  res.json({
    ok: true,
    status: session.status.toLowerCase(),
    connected: session.status === "CONNECTED",
    wsOpen: isSocketOpen(session.sock),
    connectedNumber: session.connectedNumber,
    lastConnected: session.lastConnected,
    qr: session.qr || null,
    ...syncHealth,
  });
});

app.post("/session/:id/disconnect", requireGatewayAuth, async (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId] || getOrCreateSession(sessionId);

  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }

  session.status = "DISCONNECTED";
  session.statusSyncedToNext = false;
  session.qr = null;
  session.connectedNumber = null;
  session.connectedAt = 0;
  session.receivedPendingNotifications = false;
  session.syncStuck = false;
  session.needsQrRepair = false;
  session.syncStuckAutoReconnected = false;
  session.decryptFailures = 0;

  if (session.sock) {
    const oldSock = session.sock;
    session.sock = null;
    try {
      await Promise.race([
        oldSock.logout?.().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      oldSock.ev?.removeAllListeners?.();
      oldSock.end?.();
    } catch (_e) {}
  }

  try {
    cleanAuthDirPreservingContacts(session.authDir);
  } catch (_e) {}

  res.json({ ok: true, status: "disconnected" });
});

app.post("/session/:id/presence", requireGatewayAuth, async (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId];

  if (!session?.sock || session.status !== "CONNECTED") {
    return res.status(200).json({ ok: false, skipped: true });
  }

  const { to, state } = req.body || {};
  if (!to) {
    return res.status(400).json({ error: "Campo to é obrigatório" });
  }

  let jid = to;
  if (!jid.includes("@")) {
    const cleanPhone = to.replace(/\D/g, "");
    jid = `${cleanPhone}@s.whatsapp.net`;
  } else {
    jid = jid.replace(/:[^@]+@/, "@");
  }

  try {
    await session.sock.sendPresenceUpdate(state === "paused" ? "paused" : "composing", jid);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(200).json({ ok: false, error: err.message });
  }
});

app.post("/session/:id/send", requireGatewayAuth, async (req, res) => {
  const sessionId = req.params.id;
  if (!isValidSessionId(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const session = SESSIONS[sessionId];

  if (!session?.sock || session.status !== "CONNECTED") {
    return res.status(400).json({ error: "WhatsApp desta organização não está conectado" });
  }

  const { to, text } = req.body;
  if (!to || !text) {
    return res.status(400).json({ error: "Campos to e text são obrigatórios" });
  }

  const jid = await resolveCanonicalSendJid(session, to);

  console.log(
    `[GATEWAY SENDING] Enviando mensagem pelo perfil '${session.id}' para ${jid}: "${text.slice(0, 60)}..."`,
  );

  try {
    if (text.trim()) rememberBotText(text);
    const sentMsg = await session.sock.sendMessage(jid, { text });
    if (sentMsg?.key?.id) {
      trackBotSentMsgId(sentMsg.key.id);
      processedMsgIds.add(sentMsg.key.id);
      if (sentMsg.message) {
        saveToRawMessageStore(sentMsg.key, sentMsg.message);
      }
    }
    console.log(`[GATEWAY SENT OK] Mensagem enviada com sucesso para ${jid}: ${sentMsg?.key?.id}`);
    res.json({ status: "ok", msgId: sentMsg?.key?.id });
  } catch (err) {
    console.error(`[GATEWAY SEND FAILED] Erro ao enviar para ${jid}:`, err.message);
    res.status(500).json({ error: err.message });
  }
});

// Backward compatibility with legacy /disconnect
app.post("/disconnect", requireGatewayAuth, (req, res) => {
  const targetProfile = req.body?.profile || "meu_numero";
  if (!isValidSessionId(targetProfile)) {
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });
  }
  const s = SESSIONS[targetProfile] || SESSIONS.meu_numero;
  try {
    s.status = "DISCONNECTED";
    s.statusSyncedToNext = false;
    s.qr = null;
    s.connectedNumber = null;
    s.connectedAt = 0;
    s.receivedPendingNotifications = false;
    s.syncStuck = false;
    s.needsQrRepair = false;
    s.syncStuckAutoReconnected = false;
    s.decryptFailures = 0;
    if (s.sock) {
      try {
        s.sock.ev.removeAllListeners();
        s.sock.end();
      } catch (_e) {}
      s.sock = null;
    }
    cleanAuthDirPreservingContacts(s.authDir);
    setTimeout(() => startSession(s.id), 800);
    res.json({ status: "ok", message: `Perfil '${s.apelido}' desconectado` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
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
