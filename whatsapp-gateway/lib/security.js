const path = require("node:path");
const crypto = require("node:crypto");

const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function createIsValidSessionId(authBaseDir) {
  const resolvedBase = path.resolve(authBaseDir);
  return function isValidSessionId(raw) {
    if (typeof raw !== "string" || !SESSION_ID_RE.test(raw)) return false;
    const resolvedDir = path.resolve(resolvedBase, raw);
    return resolvedDir.startsWith(`${resolvedBase}${path.sep}`);
  };
}

function timingSafeSecretEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

function createRequireGatewayAuth(gatewayAuthSecret) {
  return function requireGatewayAuth(req, res, next) {
    const provided = String(req.headers["x-gateway-secret"] || "");
    if (!provided || !timingSafeSecretEqual(provided, gatewayAuthSecret)) {
      return res.status(401).json({ ok: false, error: "Unauthorized gateway request" });
    }
    return next();
  };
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

module.exports = {
  SESSION_ID_RE,
  createIsValidSessionId,
  timingSafeSecretEqual,
  createRequireGatewayAuth,
  isSafePublicHttpsUrl,
  escapeHtml,
};
