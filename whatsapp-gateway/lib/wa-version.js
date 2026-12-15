const fs = require("node:fs");
const path = require("node:path");

const FALLBACK_WA_VERSION = [2, 3000, 1056491763];

function createWaVersionStore({ authBaseDir, fetchLatestBaileysVersion }) {
  let cachedWaVersion = null;
  let cachedWaVersionAt = 0;

  function readPersistedWaVersion() {
    try {
      const file = path.join(authBaseDir, "wa-version.json");
      if (fs.existsSync(file)) {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        if (Array.isArray(data?.version) && data.version.length === 3) {
          return data.version;
        }
      }
    } catch {}
    return null;
  }

  function writePersistedWaVersion(version) {
    try {
      if (!fs.existsSync(authBaseDir)) {
        fs.mkdirSync(authBaseDir, { recursive: true });
      }
      const file = path.join(authBaseDir, "wa-version.json");
      fs.writeFileSync(
        file,
        JSON.stringify({ version, updatedAt: new Date().toISOString() }),
        "utf8",
      );
    } catch {}
  }

  async function getLatestWaVersion() {
    if (cachedWaVersion && Date.now() - cachedWaVersionAt < 6 * 60 * 60 * 1000) {
      return cachedWaVersion;
    }
    try {
      const res = await fetchLatestBaileysVersion();
      if (
        Array.isArray(res?.version) &&
        res.version.length === 3 &&
        res.isLatest !== false &&
        !res.error
      ) {
        cachedWaVersion = res.version;
        cachedWaVersionAt = Date.now();
        writePersistedWaVersion(cachedWaVersion);
        console.log(`[GATEWAY] Versão WhatsApp Web atualizada: ${cachedWaVersion.join(".")}`);
        return cachedWaVersion;
      }
      const errDetail =
        res?.error?.message || (res?.isLatest === false ? "isLatest=false" : "resposta incompleta");
      console.warn(
        `[GATEWAY] Aviso ao consultar versão WA (${errDetail}); usando última versão válida salva.`,
      );
    } catch (err) {
      console.warn(
        "[GATEWAY] Não foi possível consultar versão do WhatsApp Web:",
        err?.message || err,
      );
    }
    const fallback = cachedWaVersion || readPersistedWaVersion() || FALLBACK_WA_VERSION;
    cachedWaVersion = fallback;
    cachedWaVersionAt = Date.now() - (5 * 60 + 50) * 60 * 1000;
    return fallback;
  }

  return {
    readPersistedWaVersion,
    writePersistedWaVersion,
    getLatestWaVersion,
  };
}

module.exports = {
  FALLBACK_WA_VERSION,
  createWaVersionStore,
};
