import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  executarReceitaLocal,
  type LocalTaskRecipe,
  type LocalTaskRun,
} from "@/lib/computer/executor";
import {
  buildSanitizedEnv,
  ensureWorkspaceDirectories,
  resolveSafeScriptPath,
  sanitizeScriptArgs,
  truncateUtf8Bytes,
  validateLanProbeUrl,
} from "@/lib/computer/sandbox";

const tempDirs: string[] = [];

async function makeTempSandbox(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "atendeai-sandbox-"));
  tempDirs.push(dir);
  await ensureWorkspaceDirectories(dir);
  return dir;
}

afterEach(async () => {
  delete process.env.LOCAL_AGENT_ENABLED;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("computer sandbox path & security guards", () => {
  it("blocks path traversal, absolute paths, shell metacharacters, and wrong extensions", async () => {
    const root = await makeTempSandbox();
    await fsp.writeFile(path.join(root, "scripts", "valid.py"), "print('ok')\n", "utf8");

    expect(resolveSafeScriptPath("../etc/passwd", "python_script", root).ok).toBe(false);
    expect(resolveSafeScriptPath("/etc/passwd", "python_script", root).ok).toBe(false);
    expect(resolveSafeScriptPath("~/secret.py", "python_script", root).ok).toBe(false);
    expect(resolveSafeScriptPath("valid.py; rm -rf /", "python_script", root).ok).toBe(false);
    expect(resolveSafeScriptPath("valid.py", "node_script", root).ok).toBe(false);
    expect(resolveSafeScriptPath("missing.py", "python_script", root).ok).toBe(false);

    const okRes = resolveSafeScriptPath("valid.py", "python_script", root);
    expect(okRes.ok).toBe(true);
  });

  it("blocks symlink escapes pointing outside scripts/", async () => {
    const root = await makeTempSandbox();
    const outsideFile = path.join(root, "outputs", "outside.py");
    await fsp.writeFile(outsideFile, "print('escape')\n", "utf8");
    const linkPath = path.join(root, "scripts", "escape.py");
    fs.symlinkSync(outsideFile, linkPath);

    const res = resolveSafeScriptPath("escape.py", "python_script", root);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.toLowerCase()).toContain("symlink");
    }
  });

  it("sanitizes script arguments without shell expansion and strips sensitive env vars", () => {
    const args = sanitizeScriptArgs({
      periodo: "7d\nrm -rf /",
      limite: 10,
      ativo: true,
      "invalid key!": "ignored",
    });
    expect(args).toEqual(["--periodo=7d rm -rf /", "--limite=10", "--ativo=true"]);

    const prevDb = process.env.DATABASE_URL;
    const prevKey = process.env.OPENAI_API_KEY;
    process.env.DATABASE_URL = "postgres://secret";
    process.env.OPENAI_API_KEY = "sk-secret";

    const env = buildSanitizedEnv("/tmp/ws");
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.ATENDEAI_WORKSPACE).toBe("/tmp/ws");

    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
  });

  it("validates IoT LAN URLs and blocks public internet & cloud metadata IPs", () => {
    expect(validateLanProbeUrl("http://192.168.1.50/telemetry").ok).toBe(true);
    expect(validateLanProbeUrl("http://127.0.0.1:5006/status").ok).toBe(true);
    expect(validateLanProbeUrl("http://esp32-lab.local/metrics").ok).toBe(true);

    expect(validateLanProbeUrl("http://169.254.169.254/latest/meta-data").ok).toBe(false);
    expect(validateLanProbeUrl("https://evil.example.com/steal").ok).toBe(false);
    expect(validateLanProbeUrl("file:///etc/passwd").ok).toBe(false);
  });

  it("truncates long UTF-8 output deterministically by byte limit", () => {
    const longText = "A".repeat(100);
    const res = truncateUtf8Bytes(longText, 32);
    expect(res.truncated).toBe(true);
    expect(res.text).toContain("saída truncada em 32 bytes");
  });
});

describe("executarReceitaLocal authorization, dry-run and real sandbox execution", () => {
  const baseRecipe = (overrides: Partial<LocalTaskRecipe> = {}): LocalTaskRecipe => ({
    id: "00000000-0000-0000-0000-000000000001",
    organization_id: "00000000-0000-0000-0000-000000000010",
    slug: "teste-node",
    name: "Script de Teste Node",
    description: "Executa um script seguro de teste.",
    category: "data_engineering",
    risk_level: "read_only",
    runner: "node_script",
    command_spec: { scriptPath: "hello.mjs" },
    timeout_ms: 10_000,
    max_output_bytes: 120,
    default_channel_code: "DADOS-ETL",
    allow_owner_whatsapp: true,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  });

  it("blocks execution when allowLocalComputerTasks is false (external WhatsApp user)", async () => {
    const root = await makeTempSandbox();
    const runs: Array<Omit<LocalTaskRun, "id" | "created_at">> = [];

    const outcome = await executarReceitaLocal({
      organizationId: "00000000-0000-0000-0000-000000000010",
      recipeSlug: "teste-node",
      triggeredBy: "owner_whatsapp",
      allowLocalComputerTasks: false,
      mode: "real",
      deps: {
        workspaceRoot: root,
        findRecipe: async () => baseRecipe(),
        recordRun: async (r) => {
          runs.push(r);
        },
      },
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.blocked).toBe(true);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("blocked");
  });

  it("blocks execution when LOCAL_AGENT_ENABLED kill-switch is false", async () => {
    process.env.LOCAL_AGENT_ENABLED = "false";
    const root = await makeTempSandbox();
    const runs: Array<Omit<LocalTaskRun, "id" | "created_at">> = [];

    const outcome = await executarReceitaLocal({
      organizationId: "00000000-0000-0000-0000-000000000010",
      recipeSlug: "teste-node",
      triggeredBy: "panel",
      allowLocalComputerTasks: true,
      mode: "real",
      deps: {
        workspaceRoot: root,
        findRecipe: async () => baseRecipe(),
        recordRun: async (r) => {
          runs.push(r);
        },
      },
    });

    expect(outcome.ok).toBe(false);
    expect(runs[0]?.status).toBe("blocked");
  });

  it("simulates cleanly in ensaio mode without running scripts or sending notifications", async () => {
    const root = await makeTempSandbox();
    await fsp.writeFile(
      path.join(root, "scripts", "hello.mjs"),
      "throw new Error('MUST NOT RUN IN ENSAIO');",
      "utf8",
    );
    const notifyChannel = vi.fn(async () => ({ ok: true, channelCode: "DADOS-ETL" }));
    const runs: Array<Omit<LocalTaskRun, "id" | "created_at">> = [];

    const outcome = await executarReceitaLocal({
      organizationId: "00000000-0000-0000-0000-000000000010",
      recipeSlug: "teste-node",
      triggeredBy: "panel",
      allowLocalComputerTasks: true,
      mode: "ensaio",
      deps: {
        workspaceRoot: root,
        findRecipe: async () => baseRecipe(),
        recordRun: async (r) => {
          runs.push(r);
        },
        notifyChannel,
      },
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.simulated).toBe(true);
    }
    expect(notifyChannel).not.toHaveBeenCalled();
    expect(runs[0]?.status).toBe("simulated");
  });

  it("executes a real sandboxed Node script, truncates stdout cleanly, and notifies channel", async () => {
    const root = await makeTempSandbox();
    await fsp.writeFile(
      path.join(root, "scripts", "hello.mjs"),
      "console.log('OK:' + process.argv.slice(2).join(',') + ':' + 'X'.repeat(200));",
      "utf8",
    );
    const notifyChannel = vi.fn(async () => ({ ok: true, channelCode: "DADOS-ETL" }));
    const runs: Array<Omit<LocalTaskRun, "id" | "created_at">> = [];

    const outcome = await executarReceitaLocal({
      organizationId: "00000000-0000-0000-0000-000000000010",
      recipeSlug: "teste-node",
      params: { lote: 42 },
      triggeredBy: "panel",
      allowLocalComputerTasks: true,
      mode: "real",
      deps: {
        workspaceRoot: root,
        findRecipe: async () => baseRecipe(),
        recordRun: async (r) => {
          runs.push(r);
        },
        notifyChannel,
      },
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok && !outcome.simulated) {
      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toContain("OK:--lote=42:");
      expect(outcome.stdout).toContain("saída truncada em 120 bytes");
      expect(outcome.notifiedChannel).toBe("DADOS-ETL");
      expect(outcome.notifyError).toBeNull();
    }
    expect(notifyChannel).toHaveBeenCalledTimes(1);
    expect(runs[0]?.status).toBe("succeeded");
  });

  it("surfaces notifyError without masking local execution success when WhatsApp channel is missing", async () => {
    const root = await makeTempSandbox();
    await fsp.writeFile(path.join(root, "scripts", "hello.mjs"), "console.log('DONE');", "utf8");
    const runs: Array<Omit<LocalTaskRun, "id" | "created_at">> = [];

    const outcome = await executarReceitaLocal({
      organizationId: "00000000-0000-0000-0000-000000000010",
      recipeSlug: "teste-node",
      triggeredBy: "panel",
      allowLocalComputerTasks: true,
      mode: "real",
      deps: {
        workspaceRoot: root,
        findRecipe: async () => baseRecipe({ default_channel_code: "MAC-OPS" }),
        recordRun: async (r) => {
          runs.push(r);
        },
        notifyChannel: async () => ({
          ok: false,
          error: 'Janela/canal "MAC-OPS" não encontrado.',
        }),
      },
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok && !outcome.simulated) {
      expect(outcome.notifiedChannel).toBeNull();
      expect(outcome.notifyError).toContain("MAC-OPS");
    }
  });
});
