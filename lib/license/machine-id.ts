import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";

let cachedMachineId: string | null = null;

/**
 * Computes a stable hardware/OS fingerprint for this computer without
 * exposing raw OS identifiers directly. Formatted as `ATD-XXXX-XXXX-XXXX`.
 */
export function getMachineId(): string {
  if (cachedMachineId) return cachedMachineId;

  const parts: string[] = [];

  if (process.platform === "darwin") {
    try {
      const out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
        encoding: "utf8",
        timeout: 2000,
      });
      const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (match?.[1]) {
        parts.push(`mac:${match[1].trim()}`);
      }
    } catch {
      // Fall back to network/host characteristics below
    }
  } else if (process.platform === "linux") {
    for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      try {
        if (fs.existsSync(candidate)) {
          const id = fs.readFileSync(candidate, "utf8").trim();
          if (id) {
            parts.push(`linux:${id}`);
            break;
          }
        }
      } catch {
        // Ignore unreadable paths
      }
    }
  } else if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "reg",
        ["query", "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
        { encoding: "utf8", timeout: 2000 },
      );
      const match = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
      if (match?.[1]) {
        parts.push(`win:${match[1].trim()}`);
      }
    } catch {
      // Fallback below
    }
  }

  if (parts.length === 0) {
    const ifaces = os.networkInterfaces();
    const macs: string[] = [];
    for (const entries of Object.values(ifaces)) {
      for (const entry of entries ?? []) {
        if (!entry.internal && entry.mac && entry.mac !== "00:00:00:00:00:00") {
          macs.push(entry.mac.toLowerCase());
        }
      }
    }
    macs.sort();
    parts.push(`${os.platform()}|${os.arch()}|${os.hostname()}|${macs[0] || "nomac"}`);
  }

  const hash = crypto
    .createHash("sha256")
    .update(`atendeai-machine-v1:${parts.join("|")}`)
    .digest("hex")
    .slice(0, 12)
    .toUpperCase();

  cachedMachineId = `ATD-${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}`;
  return cachedMachineId;
}
