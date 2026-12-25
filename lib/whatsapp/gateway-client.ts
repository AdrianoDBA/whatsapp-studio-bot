import crypto from "node:crypto";

/**
 * Returns the configured local or remote Baileys WhatsApp Gateway base URL.
 */
export function getGatewayUrl(): string {
  return process.env.WHATSAPP_GATEWAY_URL || "http://127.0.0.1:5006";
}

const INSECURE_DEV_FALLBACK_SECRET = "studio_bot_app_secret_2026";

/**
 * Derives the shared secret used by Next.js to authenticate control and send
 * requests against the local Baileys WhatsApp Gateway (`x-gateway-secret`).
 * Fail-closed in production when no strong secret is configured.
 */
export function getGatewayAuthSecret(): string {
  const explicit =
    process.env.WHATSAPP_GATEWAY_SECRET?.trim() || process.env.APP_SECRET?.trim() || "";
  if (process.env.NODE_ENV === "production") {
    if (!explicit || explicit === INSECURE_DEV_FALLBACK_SECRET || explicit.length < 16) {
      throw new Error(
        "Segredo do Gateway WhatsApp ausente ou inseguro em produção. Defina APP_SECRET ou WHATSAPP_GATEWAY_SECRET forte no .env.local.",
      );
    }
    return crypto.createHmac("sha256", explicit).update("atendeai-gateway-v1").digest("hex");
  }
  const baseSecret = explicit || INSECURE_DEV_FALLBACK_SECRET;
  return crypto.createHmac("sha256", baseSecret).update("atendeai-gateway-v1").digest("hex");
}

/**
 * Builds HTTP headers including `x-gateway-secret` for Gateway API requests.
 */
export function gatewayAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    "x-gateway-secret": getGatewayAuthSecret(),
    ...extra,
  };
}
