/**
 * DNS-verified SSRF guard shared across outbound HTTP agent actions,
 * `.ics` calendar fetches, and Meta Cloud API media downloads.
 */
import dns from "node:dns";
import net from "node:net";
import { ehIpInterno } from "@/lib/agents/acoes-url";
import { isPrivateOrLocalIp } from "@/lib/personal/ics-parser";

export type SafeHttpsOptions = {
  allowedHostSuffixes?: readonly string[];
  skipDns?: boolean;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string }>>;
};

function stripTrailingDots(hostname: string): string {
  return hostname.replace(/\.+$/, "");
}

function isHostnameExplicitlyLocal(hostname: string): boolean {
  const clean = stripTrailingDots(
    hostname
      .trim()
      .replace(/^\[|\]$/g, "")
      .toLowerCase(),
  );
  if (!clean) return true;
  if (clean === "localhost" || clean.endsWith(".local") || clean.endsWith(".internal")) {
    return true;
  }
  if (net.isIP(clean) !== 0) {
    return isPrivateOrLocalIp(clean);
  }
  return ehIpInterno(clean);
}

/**
 * Validates that a URL is HTTPS, optionally matches an allowed domain suffix list,
 * and does not point or resolve (via DNS) to any loopback, private, link-local,
 * CGNAT, multicast, or cloud metadata IP address.
 */
export async function assertSafePublicHttpsUrl(
  rawUrl: string,
  options: SafeHttpsOptions = {},
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Endereço URL inválido." };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Apenas endereços https:// públicos são permitidos por segurança.",
    };
  }

  const cleanHost = stripTrailingDots(
    parsed.hostname
      .trim()
      .replace(/^\[|\]$/g, "")
      .toLowerCase(),
  );

  if (isHostnameExplicitlyLocal(cleanHost)) {
    return {
      ok: false,
      error: "Endereço interno, local ou privado bloqueado por segurança (SSRF).",
    };
  }

  if (options.allowedHostSuffixes && options.allowedHostSuffixes.length > 0) {
    const allowed = options.allowedHostSuffixes.some((suffix) => {
      const normalized = suffix.toLowerCase();
      const bare = normalized.startsWith(".") ? normalized.slice(1) : normalized;
      return cleanHost === bare || cleanHost.endsWith(`.${bare}`);
    });
    if (!allowed) {
      return {
        ok: false,
        error: "Domínio de origem não está na lista permitida por segurança.",
      };
    }
  }

  if (!options.skipDns && net.isIP(cleanHost) === 0) {
    try {
      const lookup =
        options.lookupFn ?? ((host: string) => dns.promises.lookup(host, { all: true }));
      const records = await lookup(cleanHost);
      if (!records || records.length === 0) {
        return {
          ok: false,
          error: "Não foi possível resolver o endereço DNS do destino.",
        };
      }
      if (records.some((rec) => isPrivateOrLocalIp(rec.address))) {
        return {
          ok: false,
          error: "O domínio resolveu para um endereço IP privado/interno e foi bloqueado (SSRF).",
        };
      }
    } catch {
      return {
        ok: false,
        error: "Falha ao validar a resolução DNS do endereço de destino.",
      };
    }
  }

  return { ok: true, url: parsed };
}
