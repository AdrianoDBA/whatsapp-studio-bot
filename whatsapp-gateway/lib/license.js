const fs = require("node:fs");
const path = require("node:path");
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
    : path.join(__dirname, "..", "..", ".atendeai-license.json");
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

module.exports = {
  LICENSE_PUBLIC_KEY_PEM,
  getGatewayMachineId,
  checkGatewayLicense,
};
