import crypto from "node:crypto";

/**
 * Returns the configured local or remote Baileys WhatsApp Gateway base URL.
 */
export function getGatewayUrl(): string {
  return process.env.WHATSAPP_GATEWAY_URL || "http://127.0.0.1:5006";
}

/**
 * Derives the shared secret used by Next.js to authenticate control and send
 * requests against the local Baileys WhatsApp Gateway (`x-gateway-secret`).
 */
export function getGatewayAuthSecret(): string {
  const baseSecret =
    process.env.WHATSAPP_GATEWAY_SECRET || process.env.APP_SECRET || "studio_bot_app_secret_2026";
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
