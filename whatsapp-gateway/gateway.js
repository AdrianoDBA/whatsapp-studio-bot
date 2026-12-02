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

const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, Browsers } = require('@whiskeysockets/baileys');

let cachedWaVersion = null;
let cachedWaVersionAt = 0;
async function getLatestWaVersion() {
  if (cachedWaVersion && Date.now() - cachedWaVersionAt < 6 * 60 * 60 * 1000) {
    return cachedWaVersion;
  }
  try {
    const res = await fetchLatestBaileysVersion();
    if (Array.isArray(res?.version) && res.version.length === 3) {
      cachedWaVersion = res.version;
      cachedWaVersionAt = Date.now();
      console.log(`[GATEWAY] Versão WhatsApp Web atualizada: ${cachedWaVersion.join('.')}`);
      return cachedWaVersion;
    }
  } catch (err) {
    console.warn('[GATEWAY] Não foi possível consultar versão do WhatsApp Web:', err?.message || err);
  }
  return cachedWaVersion || undefined;
}
const QRCode = require('qrcode');
const express = require('express');
const pino = require('pino');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAU276DHkWmObnhUfXwiuH/ZVRgvsVr3hhLg8E7fydV0k=
-----END PUBLIC KEY-----`;

let cachedGwMachineId = null;
function getGatewayMachineId() {
  if (cachedGwMachineId) return cachedGwMachineId;
  const parts = [];
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 2000 });
      const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (m?.[1]) parts.push(`mac:${m[1].trim()}`);
    } catch {}
  } else if (process.platform === 'linux') {
    for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      if (fs.existsSync(p)) {
        const id = fs.readFileSync(p, 'utf8').trim();
        if (id) { parts.push(`linux:${id}`); break; }
      }
    }
  }
  if (parts.length === 0) parts.push(`${os.platform()}|${os.arch()}|${os.hostname()}`);
  const h = crypto.createHash('sha256').update(`atendeai-machine-v1:${parts.join('|')}`).digest('hex').slice(0, 12).toUpperCase();
  cachedGwMachineId = `ATD-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}`;
  return cachedGwMachineId;
}

function checkGatewayLicense() {
  const licPath = path.join(__dirname, '..', '.atendeai-license.json');
  let token = (process.env.ATENDEAI_LICENSE_KEY || '').trim();
  if (!token && fs.existsSync(licPath)) {
    try {
      token = String(JSON.parse(fs.readFileSync(licPath, 'utf8')).key || '').trim();
    } catch {}
  }
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'ATD1') return false;
  try {
    const pub = crypto.createPublicKey(LICENSE_PUBLIC_KEY_PEM);
    const okSig = crypto.verify(null, Buffer.from(parts[1], 'utf8'), pub, Buffer.from(parts[2], 'base64url'));
    if (!okSig) return false;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const machineId = getGatewayMachineId();
    if (payload.machineId !== '*' && payload.machineId.toUpperCase() !== machineId) return false;
    if (payload.expiresAt && Date.parse(payload.expiresAt) < Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

const app = express();
app.use(express.json());

const PORT = 5006;
const NEXT_PORT = process.env.NEXT_PORT || '3000';
const NEXT_WEBHOOK_URL = process.env.NEXT_WEBHOOK_URL || `http://127.0.0.1:${NEXT_PORT}/api/webhooks/whatsapp`;
const FLASK_WEBHOOK_URL = NEXT_WEBHOOK_URL;
const APP_SECRET = process.env.APP_SECRET || 'studio_bot_app_secret_2026';
const AUTH_BASE_DIR = process.env.AUTH_DIR || (fs.existsSync('/data') ? '/data/auth_session' : path.join(__dirname, 'auth_session'));

// Process error guards to prevent crash from unexpected disconnects
process.on('uncaughtException', (err) => {
  console.error('[GATEWAY UNCAUGHT EXCEPTION]', err.message);
});

process.on('unhandledRejection', (reason) => {
  console.error('[GATEWAY UNHANDLED REJECTION]', reason);
});

// Track message IDs and texts sent by the bot so we never loop on our own replies
const botSentMsgIds = new Set();
const processedMsgIds = new Set();
const recentBotTexts = new Set();

// In-Memory Message Store required by Baileys to answer encryption retry receipts
const rawMessageStore = new Map();

function saveToRawMessageStore(key, message) {
  if (!key || !key.id || !message) return;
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
  if (m.viewOnceMessageV2Extension?.message) return unwrapMessageContent(m.viewOnceMessageV2Extension.message);
  if (m.documentWithCaptionMessage?.message) return unwrapMessageContent(m.documentWithCaptionMessage.message);
  if (m.editedMessage?.message) return unwrapMessageContent(m.editedMessage.message);
  return m;
}

// Dynamic Sessions Map - Zero hardcoded profiles or pre-baked sessions
const SESSIONS = {};

function getOrCreateSession(sessionId) {
  if (!SESSIONS[sessionId]) {
    SESSIONS[sessionId] = {
      id: sessionId,
      apelido: `Instância ${sessionId}`,
      sock: null,
      status: 'DISCONNECTED',
      qr: null,
      connectedNumber: null,
      userLid: null,
      lastConnected: null,
      authDir: path.join(AUTH_BASE_DIR, sessionId),
      reconnectTimer: null,
      consecutive405: 0,
      contacts: new Map(),
      lidToPhone: new Map()
    };
    const contactsFile = path.join(SESSIONS[sessionId].authDir, 'contacts-cache.json');
    if (fs.existsSync(contactsFile)) {
      try {
        const list = JSON.parse(fs.readFileSync(contactsFile, 'utf8'));
        for (const c of list || []) {
          if (c?.phone) SESSIONS[sessionId].contacts.set(c.phone, c);
        }
      } catch {}
    }
  }
  return SESSIONS[sessionId];
}

function resolvePhoneFromLid(session, lidRaw) {
  if (!session || !lidRaw) return '';
  const lidDigits = String(lidRaw).split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || '';
  if (!lidDigits) return '';
  const cached = session.lidToPhone?.get(lidDigits);
  if (cached) return cached;
  try {
    const revFile = path.join(session.authDir, `lid-mapping-${lidDigits}_reverse.json`);
    if (fs.existsSync(revFile)) {
      const parsed = JSON.parse(fs.readFileSync(revFile, 'utf8'));
      const digits = String(parsed || '').replace(/\D/g, '');
      if (digits.length >= 8) {
        session.lidToPhone?.set(lidDigits, digits);
        return digits;
      }
    }
  } catch {}
  return '';
}

function resolveRealPhoneForMessage(session, msg, remoteJid) {
  const candidates = [remoteJid, msg?.key?.remoteJidAlt, msg?.key?.senderPn];
  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.includes('@s.whatsapp.net')) {
      const phone = cand.split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || '';
      if (phone.length >= 8) {
        if (typeof remoteJid === 'string' && remoteJid.includes('@lid')) {
          const lidDigits = remoteJid.split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || '';
          if (lidDigits) session?.lidToPhone?.set(lidDigits, phone);
        }
        return phone;
      }
    }
  }
  if (typeof remoteJid === 'string' && remoteJid.includes('@lid')) {
    return resolvePhoneFromLid(session, remoteJid);
  }
  return '';
}

function mergeSessionContacts(session, rawContacts) {
  if (!session || !Array.isArray(rawContacts) || rawContacts.length === 0) return;
  let changed = false;
  for (const c of rawContacts) {
    const jid = String(c?.id || c?.jid || '');
    if (!jid || jid.includes('@g.us') || jid.includes('broadcast')) continue;
    const rawDigits = jid.split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || '';
    if (jid.includes('@lid')) {
      const altPhone = String(c?.phoneNumber || c?.pn || '').replace(/\D/g, '');
      if (rawDigits && altPhone.length >= 8) {
        session.lidToPhone?.set(rawDigits, altPhone);
      }
      continue;
    }
    const phone = rawDigits;
    if (phone.length < 8) continue;
    const lidStr = String(c?.lid || '');
    const lidDigits = lidStr.split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || '';
    if (lidDigits) {
      session.lidToPhone?.set(lidDigits, phone);
    }
    const name = String(c?.name || c?.verifiedName || c?.notify || '').trim();
    const prev = session.contacts.get(phone);
    if (!prev || (name && prev.name !== name)) {
      session.contacts.set(phone, {
        phone,
        name: name || prev?.name || `+${phone}`,
        notify: String(c?.notify || prev?.notify || '').trim() || undefined,
      });
      changed = true;
    }
  }
  if (changed) {
    try {
      const contactsFile = path.join(session.authDir, 'contacts-cache.json');
      fs.writeFileSync(contactsFile, JSON.stringify(Array.from(session.contacts.values())), 'utf8');
    } catch {}
  }
}

async function startSession(profileId) {
  const session = SESSIONS[profileId] || getOrCreateSession(profileId);
  if (!session) return;

  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }

  if (session.sock) {
    try {
      session.sock.ev.removeAllListeners();
      session.sock.end();
    } catch (e) {}
    session.sock = null;
  }

  if (!fs.existsSync(session.authDir)) {
    fs.mkdirSync(session.authDir, { recursive: true });
  }

  try {
    const [{ state, saveCreds }, version] = await Promise.all([
      useMultiFileAuthState(session.authDir),
      getLatestWaVersion(),
    ]);

    if (state.creds?.me) {
      session.connectedNumber = state.creds.me.id ? state.creds.me.id.split(':')[0] : session.connectedNumber;
      session.userLid = state.creds.me.lid ? state.creds.me.lid.split(':')[0] : session.userLid;
    }

    const sock = makeWASocket({
      auth: state,
      ...(version ? { version } : {}),
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: Browsers.macOS('Chrome'),
      defaultQueryTimeoutMs: undefined,
      getMessage: async (key) => {
        if (!key || !key.id) return undefined;
        return rawMessageStore.get(key.id);
      }
    });

    session.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('contacts.upsert', (contacts) => {
      mergeSessionContacts(session, contacts);
    });

    sock.ev.on('contacts.update', (updates) => {
      mergeSessionContacts(session, updates);
    });

    sock.ev.on('messaging-history.set', (history) => {
      if (history?.contacts) mergeSessionContacts(session, history.contacts);
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        session.consecutive405 = 0;
        session.status = 'SCAN_QR';
        session.qr = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
        console.log(`[QR_CODE_GERADO] Perfil '${session.apelido}' (${profileId}) pronto para escaneamento.`);
      }

      if (connection === 'close') {
        const statusCode = (lastDisconnect?.error)?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const shouldReconnect = !isLoggedOut;

        if (statusCode === 405) {
          session.consecutive405 = (session.consecutive405 || 0) + 1;
        } else {
          session.consecutive405 = 0;
        }

        console.log(`[GATEWAY] Perfil '${profileId}' desconectado (código: ${statusCode}). Reconectar: ${shouldReconnect}`);
        session.status = 'DISCONNECTED';
        session.qr = null;
        session.connectedNumber = null;

        try {
          const statusBody = JSON.stringify({
            sessionId: profileId,
            status: 'disconnected'
          });
          const statusSig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(statusBody).digest('hex')}`;
          fetch(`${NEXT_WEBHOOK_URL}/status`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Hub-Signature-256': statusSig
            },
            body: statusBody
          }).catch(() => {});
        } catch (e) {}

        const shouldResetStaleAuth = isLoggedOut || (statusCode === 405 && session.consecutive405 >= 2);
        if (shouldResetStaleAuth) {
          console.log(`[GATEWAY] Perfil '${profileId}' limpando credenciais antigas (motivo: ${isLoggedOut ? 'loggedOut' : '405 repetido'})...`);
          try {
            if (fs.existsSync(session.authDir)) {
              for (const entry of fs.readdirSync(session.authDir)) {
                if (entry === 'contacts-cache.json') continue;
                fs.rmSync(path.join(session.authDir, entry), { recursive: true, force: true });
              }
            }
          } catch (e) {}
          session.consecutive405 = 0;
          session.reconnectTimer = setTimeout(() => startSession(profileId), 2000);
        } else if (shouldReconnect) {
          session.reconnectTimer = setTimeout(() => startSession(profileId), 3000);
        }
      } else if (connection === 'open') {
        session.consecutive405 = 0;
        session.status = 'CONNECTED';
        session.qr = null;
        session.connectedNumber = sock.user?.id ? sock.user.id.split(':')[0] : (session.connectedNumber || 'Conectado');
        session.userLid = sock.user?.lid ? sock.user.lid.split(':')[0] : (session.userLid || null);
        session.lastConnected = new Date().toISOString();
        console.log(`\n✅ [WHATSAPP CONECTADO] Perfil '${session.apelido}' (${profileId}): +${session.connectedNumber} (LID: ${session.userLid || 'N/A'})`);

        try {
          const statusBody = JSON.stringify({
            sessionId: profileId,
            status: 'connected',
            connectedNumber: session.connectedNumber,
            lastConnected: session.lastConnected
          });
          const statusSig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(statusBody).digest('hex')}`;
          fetch(`${NEXT_WEBHOOK_URL}/status`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Hub-Signature-256': statusSig
            },
            body: statusBody
          }).catch(() => {});
        } catch (e) {}
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      console.log(`[GATEWAY UPSERT] profile: ${profileId}, type: ${type}, total: ${messages?.length}`);

      for (const m of messages) {
        if (m.key && m.key.id && m.message) {
          saveToRawMessageStore(m.key, m.message);
        }
      }

      if (type !== 'notify' && type !== 'append') return;

      for (const msg of messages) {
        if (!msg.message) continue;

        const msgId = msg.key.id;
        if (!msgId || processedMsgIds.has(msgId) || botSentMsgIds.has(msgId)) continue;

        const unwrapped = unwrapMessageContent(msg.message);
        if (!unwrapped) continue;

        const isAudio = Boolean(unwrapped.audioMessage);
        const isImage = Boolean(unwrapped.imageMessage);
        const text = (
          unwrapped.conversation ||
          unwrapped.extendedTextMessage?.text ||
          unwrapped.imageMessage?.caption ||
          unwrapped.videoMessage?.caption ||
          (isAudio ? '[Mensagem de Áudio]' : isImage ? '[Imagem recebida]' : '')
        ).trim();

        if (!text && !isAudio && !isImage) continue;

        let mediaPayload = null;
        if (isAudio || isImage) {
          try {
            const mediaBuffer = await downloadMediaMessage(
              msg,
              'buffer',
              {},
              { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
            );
            if (Buffer.isBuffer(mediaBuffer) && mediaBuffer.length > 0 && mediaBuffer.length <= 6 * 1024 * 1024) {
              mediaPayload = {
                kind: isAudio ? 'audio' : 'image',
                mimeType:
                  unwrapped.audioMessage?.mimetype ||
                  unwrapped.imageMessage?.mimetype ||
                  (isAudio ? 'audio/ogg' : 'image/jpeg'),
                base64: mediaBuffer.toString('base64')
              };
            }
          } catch (mediaErr) {
            console.warn(`[GATEWAY MEDIA WARN] Falha ao baixar mídia do perfil '${profileId}':`, mediaErr.message);
          }
        }

        const remoteJid = msg.key.remoteJid || '';
        if (remoteJid.includes('@g.us') || remoteJid.includes('status@broadcast')) {
          continue;
        }

        const isFromMe = Boolean(msg.key.fromMe);
        const cleanPhone = (session.connectedNumber || '').replace(/\D/g, '');
        const cleanRemote = remoteJid.replace(/\D/g, '');
        const currentLid = (sock.user?.lid ? sock.user.lid.split(':')[0] : (session.userLid || '')).replace(/\D/g, '');
        const last8User = cleanPhone.slice(-8);
        const last8Remote = cleanRemote.slice(-8);

        // Auto-conversa (quando o dono do bot conversa com ele mesmo no WhatsApp para testar)
        const isSelfChat = isFromMe && (
          (Boolean(cleanPhone) && (remoteJid.includes(cleanPhone) || cleanRemote.includes(cleanPhone))) ||
          (Boolean(currentLid) && (remoteJid.includes(currentLid) || cleanRemote.includes(currentLid))) ||
          (Boolean(last8User) && Boolean(last8Remote) && last8User === last8Remote)
        );

        console.log(`[GATEWAY MSG CHECK] perfil: ${profileId} | fromMe: ${isFromMe} | isSelf: ${isSelfChat} | remote: ${remoteJid} | text: "${text.slice(0, 40)}"`);

        // Se for mensagem enviada manualmente pelo dono para outros contatos normais, não responde (não é bot conversando com cliente)
        if (isFromMe && !isSelfChat) {
          continue;
        }

        // Anti-loop
        if (recentBotTexts.has(text)) {
          continue;
        }

        processedMsgIds.add(msgId);
        if (processedMsgIds.size > 2000) {
          const oldest = processedMsgIds.values().next().value;
          processedMsgIds.delete(oldest);
        }

        const resolvedPhone = resolveRealPhoneForMessage(session, msg, remoteJid);
        const contactLid = remoteJid.includes('@lid')
          ? (remoteJid.split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || '')
          : '';
        const cachedContactName = resolvedPhone ? session.contacts.get(resolvedPhone)?.name : '';
        const pushName = msg.pushName || cachedContactName || (isSelfChat ? 'Você' : 'Cliente');
        if (msg.pushName && remoteJid.includes('@s.whatsapp.net')) {
          mergeSessionContacts(session, [{ id: remoteJid, notify: msg.pushName }]);
        }
        if (!checkGatewayLicense()) {
          console.warn('[GATEWAY LICENSE LOCKED] Instalação não licenciada — mensagem ignorada até ativação.');
          continue;
        }
        console.log(`[GATEWAY INCOMING] Perfil: ${profileId} | De: ${remoteJid} | tel: ${resolvedPhone || 'N/A'} (${pushName}) | Texto: "${text}" | isSelf: ${isSelfChat}`);

        // Forward to Next.js webhook
        try {
          const bodyStr = JSON.stringify({
            from: remoteJid,
            resolvedPhone: resolvedPhone || undefined,
            contactLid: contactLid || undefined,
            name: pushName,
            type: isAudio ? 'audio' : isImage ? 'image' : 'text',
            text: text,
            message: { body: text },
            media: mediaPayload,
            id: msgId,
            source: 'baileys_gateway',
            is_self_chat: isSelfChat,
            phone_number_id: session.connectedNumber || '',
            phoneNumberId: session.connectedNumber || '',
            sessionId: profileId,
            profile: profileId
          });
          const sig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(bodyStr).digest('hex')}`;
          await fetch(NEXT_WEBHOOK_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Hub-Signature-256': sig
            },
            body: bodyStr
          });
        } catch (err) {
          console.error(`[GATEWAY ERROR] Falha ao encaminhar mensagem do perfil '${profileId}' para Next.js:`, err.message);
        }
      }
    });
  } catch (err) {
    console.error(`[GATEWAY ERROR] Falha ao iniciar sessão '${profileId}':`, err.message);
    session.reconnectTimer = setTimeout(() => startSession(profileId), 4000);
  }
}

function startAllSessions() {
  if (fs.existsSync(AUTH_BASE_DIR)) {
    try {
      const dirs = fs.readdirSync(AUTH_BASE_DIR, { withFileTypes: true });
      for (const d of dirs) {
        if (d.isDirectory()) {
          const credsFile = path.join(AUTH_BASE_DIR, d.name, 'creds.json');
          if (fs.existsSync(credsFile)) {
            console.log(`[GATEWAY] Retomando sessão salva para o workspace: ${d.name}`);
            startSession(d.name);
          }
        }
      }
    } catch (e) {
      console.error('[GATEWAY] Erro ao carregar sessões salvas:', e.message);
    }
  }
}

// REST Endpoints
app.get('/profiles', (req, res) => {
  const result = {};
  for (const [pid, s] of Object.entries(SESSIONS)) {
    result[pid] = {
      id: s.id,
      apelido: s.apelido,
      status: s.status,
      qr: s.qr,
      connectedNumber: s.connectedNumber,
      lastConnected: s.lastConnected
    };
  }
  res.json({ ok: true, profiles: result });
});

app.get('/profiles/:profile/status', (req, res) => {
  const pid = req.params.profile;
  const s = SESSIONS[pid];
  if (!s) {
    return res.status(404).json({ ok: false, error: 'Perfil não encontrado' });
  }
  res.json({
    ok: true,
    id: s.id,
    apelido: s.apelido,
    status: s.status,
    qr: s.qr,
    connectedNumber: s.connectedNumber,
    lastConnected: s.lastConnected
  });
});

// Backward compatibility with legacy /status
app.get('/status', (req, res) => {
  const targetProfile = req.query.profile || 'default';
  const s = SESSIONS[targetProfile] || getOrCreateSession(targetProfile);
  res.json({
    status: s.status || 'DISCONNECTED',
    qr: s.qr || null,
    connectedNumber: s.connectedNumber || null,
    profile: s.id,
    apelido: s.apelido || s.id,
    lastConnected: s.lastConnected || null
  });
});

app.get('/generate-qr', async (req, res) => {
  try {
    const text = req.query.text || 'https://localhost:5005/conectar';
    const dataUrl = await QRCode.toDataURL(text, {
      width: 320,
      margin: 2,
      color: { dark: '#111b21', light: '#ffffff' }
    });
    res.json({ qr: dataUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/send', async (req, res) => {
  const { to, text, buttons, imageUrl, caption, profile } = req.body;

  // Determine which profile session to use
  let activeSession = null;
  if (profile && SESSIONS[profile] && SESSIONS[profile].status === 'CONNECTED') {
    activeSession = SESSIONS[profile];
  } else {
    // Pick first connected session or bot_estudio or meu_numero
    for (const pid of ['bot_estudio', 'meu_numero', 'esposa', 'filho']) {
      if (SESSIONS[pid]?.status === 'CONNECTED') {
        activeSession = SESSIONS[pid];
        break;
      }
    }
  }

  if (!activeSession || !activeSession.sock || activeSession.status !== 'CONNECTED') {
    return res.status(400).json({ error: 'Nenhum WhatsApp conectado via QR Code no momento' });
  }

  let jid = to;
  if (!jid.includes('@')) {
    const cleanPhone = to.replace(/\D/g, '');
    jid = `${cleanPhone}@s.whatsapp.net`;
  } else {
    jid = jid.replace(/:[^@]+@/, '@');
  }

  try {
    let sentMsg = null;
    if (imageUrl) {
      if (caption) recentBotTexts.add(caption.trim());
      sentMsg = await activeSession.sock.sendMessage(jid, {
        image: { url: imageUrl },
        caption: caption || ''
      });
      console.log(`[GATEWAY OUTGOING IMAGE] Foto enviada pelo perfil '${activeSession.id}' para ${jid}: ${imageUrl}`);
    } else {
      let fullText = text || '';
      if (buttons && buttons.length > 0) {
        fullText += '\n\n' + buttons.map((b, i) => `👉 *${i + 1}. ${b.title || b}*`).join('\n');
      }

      if (fullText.trim()) {
        recentBotTexts.add(fullText.trim());
        if (recentBotTexts.size > 500) {
          const oldestText = recentBotTexts.values().next().value;
          recentBotTexts.delete(oldestText);
        }
      }

      sentMsg = await activeSession.sock.sendMessage(jid, { text: fullText });
      console.log(`[GATEWAY OUTGOING TEXT] Mensagem enviada pelo perfil '${activeSession.id}' para ${jid}`);
    }

    if (sentMsg?.key?.id) {
      botSentMsgIds.add(sentMsg.key.id);
      processedMsgIds.add(sentMsg.key.id);
      if (sentMsg.message) {
        saveToRawMessageStore(sentMsg.key, sentMsg.message);
      }
    }

    res.json({ status: 'ok', profile: activeSession.id });
  } catch (err) {
    console.error(`[GATEWAY SEND ERROR] Perfil '${activeSession.id}': ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

app.post('/profiles/:profile/disconnect', (req, res) => {
  const pid = req.params.profile;
  const s = SESSIONS[pid];
  if (!s) {
    return res.status(404).json({ ok: false, error: 'Perfil não encontrado' });
  }

  try {
    s.status = 'DISCONNECTED';
    s.qr = null;
    s.connectedNumber = null;
    if (s.sock) {
      try {
        s.sock.ev.removeAllListeners();
        s.sock.end();
      } catch (e) {}
      s.sock = null;
    }
    if (fs.existsSync(s.authDir)) {
      fs.rmSync(s.authDir, { recursive: true, force: true });
    }
    setTimeout(() => startSession(pid), 800);
    res.json({ ok: true, status: 'ok', message: `Perfil '${s.apelido}' desconectado com sucesso` });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/profiles/:profile/reconnect', (req, res) => {
  const pid = req.params.profile;
  const s = SESSIONS[pid];
  if (!s) {
    return res.status(404).json({ ok: false, error: 'Perfil não encontrado' });
  }

  s.status = 'DISCONNECTED';
  s.qr = null;
  setTimeout(() => startSession(pid), 500);
  res.json({ ok: true, message: `Reconexão do perfil '${s.apelido}' iniciada.` });
});

// Dynamic Multi-Tenant Session Management
app.get('/session/:id/contacts', (req, res) => {
  const sessionId = req.params.id;
  const session = SESSIONS[sessionId] || getOrCreateSession(sessionId);
  const contacts = Array.from(session.contacts.values()).sort((a, b) =>
    String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'),
  );
  res.json({ ok: true, total: contacts.length, contacts });
});

app.get('/session/:id/resolve-lid/:lid', (req, res) => {
  const sessionId = req.params.id;
  const session = SESSIONS[sessionId] || getOrCreateSession(sessionId);
  const lid = String(req.params.lid || '').trim();
  const phone = resolvePhoneFromLid(session, lid);
  res.json({ ok: true, lid, phone: phone || null });
});

app.get('/session/:id/qr', async (req, res) => {
  if (!checkGatewayLicense()) {
    return res.status(403).json({
      status: 'locked',
      connected: false,
      error: 'Sistema aguardando chave de ativação neste computador (/ativar).',
    });
  }
  const sessionId = req.params.id;
  const session = getOrCreateSession(sessionId);

  if (session.status === 'CONNECTED') {
    return res.json({ status: 'connected', connected: true, connectedNumber: session.connectedNumber });
  }

  if (!session.sock) {
    startSession(sessionId);
  }

  // Se já tiver QR pronto
  if (session.qr) {
    return res.json({ status: 'qr_ready', connected: false, qr: session.qr });
  }

  // Espera até 12 segundos para o QR code ser gerado pelo Baileys
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (session.qr) {
      return res.json({ status: 'qr_ready', connected: false, qr: session.qr });
    }
    if (session.status === 'CONNECTED') {
      return res.json({ status: 'connected', connected: true, connectedNumber: session.connectedNumber });
    }
  }

  res.json({ status: session.status, connected: session.status === 'CONNECTED', qr: session.qr });
});

app.get('/session/:id/status', (req, res) => {
  const sessionId = req.params.id;
  const session = SESSIONS[sessionId];
  if (!session) {
    return res.json({ status: 'disconnected', connected: false });
  }
  res.json({
    ok: true,
    status: session.status.toLowerCase(),
    connected: session.status === 'CONNECTED',
    connectedNumber: session.connectedNumber,
    lastConnected: session.lastConnected,
    qr: session.qr || null,
  });
});

app.post('/session/:id/disconnect', (req, res) => {
  const sessionId = req.params.id;
  const session = SESSIONS[sessionId];
  if (!session) {
    return res.json({ ok: true });
  }

  session.status = 'DISCONNECTED';
  session.qr = null;
  session.connectedNumber = null;

  if (session.sock) {
    try {
      session.sock.ev.removeAllListeners();
      session.sock.end();
    } catch (e) {}
    session.sock = null;
  }

  if (fs.existsSync(session.authDir)) {
    try {
      fs.rmSync(session.authDir, { recursive: true, force: true });
    } catch (e) {}
  }

  res.json({ ok: true, status: 'disconnected' });
});

app.post('/session/:id/presence', async (req, res) => {
  const sessionId = req.params.id;
  const session = SESSIONS[sessionId];

  if (!session || !session.sock || session.status !== 'CONNECTED') {
    return res.status(200).json({ ok: false, skipped: true });
  }

  const { to, state } = req.body || {};
  if (!to) {
    return res.status(400).json({ error: 'Campo to é obrigatório' });
  }

  let jid = to;
  if (!jid.includes('@')) {
    const cleanPhone = to.replace(/\D/g, '');
    jid = `${cleanPhone}@s.whatsapp.net`;
  } else {
    jid = jid.replace(/:[^@]+@/, '@');
  }

  try {
    await session.sock.sendPresenceUpdate(state === 'paused' ? 'paused' : 'composing', jid);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(200).json({ ok: false, error: err.message });
  }
});

app.post('/session/:id/send', async (req, res) => {
  const sessionId = req.params.id;
  const session = SESSIONS[sessionId];

  if (!session || !session.sock || session.status !== 'CONNECTED') {
    return res.status(400).json({ error: 'WhatsApp desta organização não está conectado' });
  }

  const { to, text } = req.body;
  if (!to || !text) {
    return res.status(400).json({ error: 'Campos to e text são obrigatórios' });
  }

  let jid = to;
  if (!jid.includes('@')) {
    const cleanPhone = to.replace(/\D/g, '');
    jid = `${cleanPhone}@s.whatsapp.net`;
  } else {
    // Normaliza JIDs com sufixo de dispositivo (ex: 553488412981:12@s.whatsapp.net -> 553488412981@s.whatsapp.net)
    jid = jid.replace(/:[^@]+@/, '@');
  }

  console.log(`[GATEWAY SENDING] Enviando mensagem pelo perfil '${session.id}' para ${jid}: "${text.slice(0, 60)}..."`);

  try {
    const sentMsg = await session.sock.sendMessage(jid, { text });
    if (sentMsg?.key?.id) {
      botSentMsgIds.add(sentMsg.key.id);
      processedMsgIds.add(sentMsg.key.id);
      if (text.trim()) recentBotTexts.add(text.trim());
    }
    console.log(`[GATEWAY SENT OK] Mensagem enviada com sucesso para ${jid}: ${sentMsg?.key?.id}`);
    res.json({ status: 'ok', msgId: sentMsg?.key?.id });
  } catch (err) {
    console.error(`[GATEWAY SEND FAILED] Erro ao enviar para ${jid}:`, err.message);
    res.status(500).json({ error: err.message });
  }
});

// Backward compatibility with legacy /disconnect
app.post('/disconnect', (req, res) => {
  const targetProfile = req.body?.profile || 'meu_numero';
  const s = SESSIONS[targetProfile] || SESSIONS.meu_numero;
  try {
    s.status = 'DISCONNECTED';
    s.qr = null;
    s.connectedNumber = null;
    if (s.sock) {
      try {
        s.sock.ev.removeAllListeners();
        s.sock.end();
      } catch (e) {}
      s.sock = null;
    }
    if (fs.existsSync(s.authDir)) {
      fs.rmSync(s.authDir, { recursive: true, force: true });
    }
    setTimeout(() => startSession(s.id), 800);
    res.json({ status: 'ok', message: `Perfil '${s.apelido}' desconectado` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[WHATSAPP GATEWAY] Multi-Sessão rodando na porta ${PORT}`);
  startAllSessions();
});
