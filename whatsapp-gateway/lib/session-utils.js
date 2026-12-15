const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const RECENT_BOT_TEXT_TTL_MS = 60_000;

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

function createAntiEchoTracker() {
  const botSentMsgIds = new Set();
  const processedMsgIds = new Set();
  const recentBotTexts = new Map();

  function trackBotSentMsgId(id) {
    if (!id) return;
    botSentMsgIds.add(id);
    if (botSentMsgIds.size > 2000) {
      const oldest = botSentMsgIds.values().next().value;
      botSentMsgIds.delete(oldest);
    }
  }

  function markProcessedMsgId(id) {
    if (!id) return;
    processedMsgIds.add(id);
    if (processedMsgIds.size > 2000) {
      const oldest = processedMsgIds.values().next().value;
      processedMsgIds.delete(oldest);
    }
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

  return {
    botSentMsgIds,
    processedMsgIds,
    trackBotSentMsgId,
    markProcessedMsgId,
    rememberBotText,
    hasRecentBotText,
  };
}

function isSocketOpen(sock) {
  if (!sock) return false;
  const ws = sock.ws;
  if (!ws) return false;
  return ws.isOpen === true || ws.readyState === 1;
}

function createNextWebhookPoster({ appSecret, isShuttingDown }) {
  return async function postToNextWithRetry(url, payloadObj, label, maxAttempts = 6) {
    const bodyStr = JSON.stringify(payloadObj);
    const sig = `sha256=${crypto.createHmac("sha256", appSecret).update(bodyStr).digest("hex")}`;
    const retryDelaysMs = [500, 1000, 2000, 3000, 5000];

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (isShuttingDown()) return false;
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
  };
}

function createRawMessageStore() {
  const rawMessageStore = new Map();
  return {
    get(id) {
      return id ? rawMessageStore.get(id) : undefined;
    },
    save(key, message) {
      if (!key?.id || !message) return;
      rawMessageStore.set(key.id, message);
      if (rawMessageStore.size > 2000) {
        const oldestKey = rawMessageStore.keys().next().value;
        rawMessageStore.delete(oldestKey);
      }
    },
  };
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

module.exports = {
  cleanAuthDirPreservingContacts,
  computeSessionSyncHealth,
  createSimpleCache,
  createAntiEchoTracker,
  isSocketOpen,
  createNextWebhookPoster,
  createRawMessageStore,
  unwrapMessageContent,
};
