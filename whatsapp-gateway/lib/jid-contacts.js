const fs = require("node:fs");
const path = require("node:path");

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

module.exports = {
  resolvePhoneFromLid,
  resolveRealPhoneForMessage,
  resolveCanonicalSendJid,
  getGroupInfoCached,
  mergeSessionContacts,
  clearCorruptedSignalSessionsForSender,
};
