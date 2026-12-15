const fs = require("node:fs");
const path = require("node:path");

function registerGatewayRoutes(app, ctx) {
  const {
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
  } = ctx;

  app.get("/", (_req, res) => {
    const all = Object.values(SESSIONS);
    const connectedCount = all.filter(
      (s) => s.status === "CONNECTED" && isSocketOpen(s.sock),
    ).length;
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
    const connectedCount = all.filter(
      (s) => s.status === "CONNECTED" && isSocketOpen(s.sock),
    ).length;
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

    let activeSession = null;
    if (profile && SESSIONS[profile] && SESSIONS[profile].status === "CONNECTED") {
      activeSession = SESSIONS[profile];
    } else {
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
        if (caption) antiEcho.rememberBotText(caption);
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
          antiEcho.rememberBotText(fullText);
        }

        sentMsg = await activeSession.sock.sendMessage(jid, { text: fullText });
        console.log(
          `[GATEWAY OUTGOING TEXT] Mensagem enviada pelo perfil '${activeSession.id}' para ${jid}`,
        );
      }

      if (sentMsg?.key?.id) {
        antiEcho.trackBotSentMsgId(sentMsg.key.id);
        antiEcho.markProcessedMsgId(sentMsg.key.id);
        if (sentMsg.message) {
          rawMessages.save(sentMsg.key, sentMsg.message);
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
      res.json({
        ok: true,
        status: "ok",
        message: `Perfil '${s.apelido}' desconectado com sucesso`,
      });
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

    if (session.qr) {
      return res.json({ status: "qr_ready", connected: false, qr: session.qr });
    }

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
      if (text.trim()) antiEcho.rememberBotText(text);
      const sentMsg = await session.sock.sendMessage(jid, { text });
      if (sentMsg?.key?.id) {
        antiEcho.trackBotSentMsgId(sentMsg.key.id);
        antiEcho.markProcessedMsgId(sentMsg.key.id);
        if (sentMsg.message) {
          rawMessages.save(sentMsg.key, sentMsg.message);
        }
      }
      console.log(
        `[GATEWAY SENT OK] Mensagem enviada com sucesso para ${jid}: ${sentMsg?.key?.id}`,
      );
      res.json({ status: "ok", msgId: sentMsg?.key?.id });
    } catch (err) {
      console.error(`[GATEWAY SEND FAILED] Erro ao enviar para ${jid}:`, err.message);
      res.status(500).json({ error: err.message });
    }
  });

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
}

module.exports = {
  registerGatewayRoutes,
};
