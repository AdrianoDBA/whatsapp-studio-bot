import crypto from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gerenciarArquivoSandbox } from "@/lib/computer/mac-commands";
import { buildSanitizedEnv } from "@/lib/computer/sandbox";
import {
  fetchTodayIcsEvents,
  isPrivateOrLocalIp,
  validateIcsCalendarUrl,
} from "@/lib/personal/ics-parser";
import { gatewayAuthHeaders, getGatewayAuthSecret } from "@/lib/whatsapp/gateway-client";
import { timingSafeStringEqual } from "@/lib/whatsapp/hmac";

const {
  mockSupabaseFrom,
  mockPoolQuery,
  mockEnviarWhatsApp,
  mockProcessarSlash,
  mockGetLicenseStatus,
} = vi.hoisted(() => {
  const mockInboxMessages = [
    { id: "m3", content: "Terceira (mais recente)", created_at: "2026-12-07T12:02:00Z" },
    { id: "m2", content: "Segunda", created_at: "2026-12-07T12:01:00Z" },
    { id: "m1", content: "Primeira (mais antiga)", created_at: "2026-12-07T12:00:00Z" },
  ];

  const mockSupabaseFrom = vi.fn((table: string) => {
    if (table === "whatsapp_conversations") {
      return {
        select: () => ({
          eq: (col: string, val: string) => {
            if (col === "id") {
              return {
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: val,
                      contact_jid: "120363000000000001@g.us",
                      contact_phone: "120363000000000001",
                      instance_id: "inst-1",
                    },
                    error: null,
                  }),
                }),
              };
            }
            return {
              order: () => ({
                limit: async () => ({ data: [{ id: "conv-1" }], error: null }),
              }),
            };
          },
        }),
      };
    }
    return {
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: async () => ({ data: mockInboxMessages, error: null }),
          }),
        }),
      }),
    };
  });

  return {
    mockSupabaseFrom,
    mockPoolQuery: vi.fn(),
    mockEnviarWhatsApp: vi.fn(),
    mockProcessarSlash: vi.fn(),
    mockGetLicenseStatus: vi.fn(() => ({
      valid: true,
      machineId: "ATD-TEST-0000-0001",
      licensee: "Test",
      issuedAt: "2026-12-01T00:00:00Z",
      expiresAt: null,
      source: "file" as const,
    })),
  };
});

vi.mock("@/lib/license/verify", () => ({
  getLicenseStatus: mockGetLicenseStatus,
}));

vi.mock("@/lib/auth/guards", () => ({
  getCurrentUser: vi.fn(async () => null),
  requireOrgMember: vi.fn(async () => ({
    org: { id: "11111111-1111-4111-8111-111111111111", slug: "studio", name: "Studio" },
    user: { id: "user-1" },
  })),
  requireOrgRole: vi.fn(async () => ({
    org: { id: "11111111-1111-4111-8111-111111111111", slug: "studio", name: "Studio" },
    user: { id: "user-1" },
  })),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: mockSupabaseFrom,
  })),
}));

vi.mock("@/lib/automation/pg", () => ({
  systemPool: () => ({
    query: mockPoolQuery,
  }),
}));

vi.mock("@/lib/whatsapp/send", () => ({
  enviarMensagemWhatsApp: mockEnviarWhatsApp,
  enviarPresencaWhatsApp: vi.fn(),
  notificarDonoWhatsApp: vi.fn(),
}));

vi.mock("@/lib/computer/group-commands", async () => {
  const actual = await vi.importActual<typeof import("@/lib/computer/group-commands")>(
    "@/lib/computer/group-commands",
  );
  return {
    ...actual,
    processarAtalhoGrupoWhatsApp: mockProcessarSlash,
  };
});

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mockPoolQuery.mockReset();
  mockEnviarWhatsApp.mockReset();
  mockProcessarSlash.mockReset();
  mockGetLicenseStatus.mockReturnValue({
    valid: true,
    machineId: "ATD-TEST-0000-0001",
    licensee: "Test",
    issuedAt: "2026-12-01T00:00:00Z",
    expiresAt: null,
    source: "file" as const,
  });
});

describe("Segurança, Gateway Auth, Inbox e Blindagem SSRF", () => {
  it("gera header x-gateway-secret determinístico compatível com gateway.js", () => {
    const base =
      process.env.WHATSAPP_GATEWAY_SECRET || process.env.APP_SECRET || "studio_bot_app_secret_2026";
    const expected = crypto.createHmac("sha256", base).update("atendeai-gateway-v1").digest("hex");
    expect(getGatewayAuthSecret()).toBe(expected);
    expect(gatewayAuthHeaders({ "Content-Type": "application/json" })).toEqual({
      "x-gateway-secret": expected,
      "Content-Type": "application/json",
    });
  });

  it("hardening completo presente em whatsapp-gateway/gateway.js", () => {
    const gwDir = path.join(process.cwd(), "whatsapp-gateway");
    const libDir = path.join(gwDir, "lib");
    const libFiles = fs.existsSync(libDir)
      ? fs
          .readdirSync(libDir)
          .filter((f) => f.endsWith(".js"))
          .map((f) => fs.readFileSync(path.join(libDir, f), "utf8"))
      : [];
    const gw = [fs.readFileSync(path.join(gwDir, "gateway.js"), "utf8"), ...libFiles].join("\n");
    expect(gw).toContain('app.disable("x-powered-by")');
    expect(gw).toContain("requireGatewayAuth");
    expect(gw).toContain("isValidSessionId");
    expect(gw).toContain("isSafePublicHttpsUrl");
    expect(gw).toContain('app.get("/", (_req, res) =>');
    expect(gw).toContain("receivedPendingNotifications");
    expect(gw).toContain("syncStuck");
    expect(gw).toContain("needsQrRepair");
    expect(gw).toContain("cleanAuthDirPreservingContacts");
  });

  it("Inbox API e SSR carregam as 500 mensagens MAIS RECENTES em ordem cronológica", async () => {
    const inboxRouteSrc = fs.readFileSync(
      path.join(process.cwd(), "app/api/whatsapp/inbox/route.ts"),
      "utf8",
    );
    const inboxPageSrc = fs.readFileSync(
      path.join(process.cwd(), "app/(app)/app/[orgSlug]/conversas/page.tsx"),
      "utf8",
    );
    expect(inboxRouteSrc).toContain('.order("created_at", { ascending: false })');
    expect(inboxRouteSrc).toContain(".reverse()");
    expect(inboxPageSrc).toContain('.order("created_at", { ascending: false })');
    expect(inboxPageSrc).toContain(".reverse()");

    const { GET } = await import("@/app/api/whatsapp/inbox/route");
    const res = await GET(new Request("http://127.0.0.1:3000/api/whatsapp/inbox?orgSlug=studio"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      messages: Array<{ id: string }>;
    };
    expect(json.ok).toBe(true);
    expect(json.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("executa comandos slash (/status) enviados pelo Painel Web dentro de grupo autorizado", async () => {
    mockEnviarWhatsApp
      .mockResolvedValueOnce({ ok: true, provider: "baileys", messageId: "out-human-1" })
      .mockResolvedValueOnce({ ok: true, provider: "baileys", messageId: "out-ai-1" });

    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: "db-msg-human" }] }) // INSERT human msg
      .mockResolvedValueOnce({ rows: [] }) // UPDATE conv preview
      .mockResolvedValueOnce({
        rows: [
          {
            id: "chan-1",
            code: "MAC-OPS",
            name: "Alertas do Mac",
            default_agent_id: "agent-mac",
            default_agent_name: "Guardião do Mac",
            command_level: 3,
          },
        ],
      }) // SELECT whatsapp_channels
      .mockResolvedValueOnce({ rows: [{ remote_whatsapp_commands_enabled: true }] }) // kill-switch check
      .mockResolvedValueOnce({ rows: [{ id: "db-msg-ai" }] }) // INSERT ai reply
      .mockResolvedValueOnce({ rows: [] }); // UPDATE conv preview after reply

    mockProcessarSlash.mockResolvedValueOnce("Diagnóstico do Mac OK: CPU livre");

    const { enviarMensagemManualAction } = await import("@/lib/whatsapp/conversations-actions");
    const result = await enviarMensagemManualAction({
      orgSlug: "studio",
      conversationId: "11111111-1111-4111-8111-111111111111",
      mensagem: "/status",
      pausarBot: false,
    });

    expect(result.ok).toBe(true);
    expect(mockProcessarSlash).toHaveBeenCalledTimes(1);
    expect(mockEnviarWhatsApp).toHaveBeenCalledTimes(2);
    expect(mockEnviarWhatsApp).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        to: "120363000000000001@g.us",
        text: "Diagnóstico do Mac OK: CPU livre",
      }),
    );
  });

  it("bloqueia SSRF por IPv6, IPv4 privado/CGNAT, DNS rebinding e redirect para localhost", async () => {
    expect(isPrivateOrLocalIp("::1")).toBe(true);
    expect(isPrivateOrLocalIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrLocalIp("fe80::1")).toBe(true);
    expect(isPrivateOrLocalIp("fc00::1")).toBe(true);
    expect(isPrivateOrLocalIp("100.64.0.1")).toBe(true);
    expect(isPrivateOrLocalIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrLocalIp("8.8.8.8")).toBe(false);

    expect(validateIcsCalendarUrl("https://[::1]/test.ics").ok).toBe(false);
    expect(validateIcsCalendarUrl("https://[::ffff:127.0.0.1]/test.ics").ok).toBe(false);
    expect(validateIcsCalendarUrl("https://100.64.0.10/test.ics").ok).toBe(false);

    // DNS rebinding simulation: public domain resolves to 127.0.0.1 -> must abort BEFORE fetch
    const lookupSpy = vi
      .spyOn(dns.promises, "lookup")
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }] as never);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const rebindResult = await fetchTodayIcsEvents({
      url: "https://rebinding-attack.example/cal.ics",
      targetDateIso: "2026-12-07",
      timezone: "America/Sao_Paulo",
    });
    expect(rebindResult).toEqual([]);
    expect(lookupSpy).toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    // Redirect to localhost must also be aborted
    lookupSpy.mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
    fetchMock.mockResolvedValueOnce(
      new Response("", {
        status: 302,
        headers: { location: "https://127.0.0.1/secret" },
      }),
    );
    const redirectResult = await fetchTodayIcsEvents({
      url: "https://redirect-attack.example/cal.ics",
      targetDateIso: "2026-12-07",
      timezone: "America/Sao_Paulo",
    });
    expect(redirectResult).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("filtra segredos em buildSanitizedEnv e bloqueia leitura de credenciais no sandbox", async () => {
    const prevAppSecret = process.env.APP_SECRET;
    const prevGwSecret = process.env.WHATSAPP_GATEWAY_SECRET;
    const prevEncKey = process.env.ENCRYPTION_KEY;
    process.env.APP_SECRET = "test-secret";
    process.env.WHATSAPP_GATEWAY_SECRET = "test-gw-secret";
    process.env.ENCRYPTION_KEY = "test-enc-key";

    try {
      const sanitized = buildSanitizedEnv();
      expect(sanitized.APP_SECRET).toBeUndefined();
      expect(sanitized.WHATSAPP_GATEWAY_SECRET).toBeUndefined();
      expect(sanitized.ENCRYPTION_KEY).toBeUndefined();
    } finally {
      if (prevAppSecret === undefined) delete process.env.APP_SECRET;
      else process.env.APP_SECRET = prevAppSecret;
      if (prevGwSecret === undefined) delete process.env.WHATSAPP_GATEWAY_SECRET;
      else process.env.WHATSAPP_GATEWAY_SECRET = prevGwSecret;
      if (prevEncKey === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = prevEncKey;
    }

    const credsRead = await gerenciarArquivoSandbox({
      mode: "real",
      action: "read",
      area: "project",
      relativePath: "whatsapp-gateway/auth_session/creds.json",
      allowLocalComputerTasks: true,
      commandLevel: 3,
    });
    expect(credsRead.ok).toBe(false);

    const licenseRead = await gerenciarArquivoSandbox({
      mode: "real",
      action: "read",
      area: "project",
      relativePath: ".atendeai-license.json",
      allowLocalComputerTasks: true,
      commandLevel: 3,
    });
    expect(licenseRead.ok).toBe(false);
  });

  it("compara VERIFY_TOKEN em tempo constante e rejeita webhook > 5MB", async () => {
    expect(timingSafeStringEqual("abc123", "abc123")).toBe(true);
    expect(timingSafeStringEqual("abc123", "abc124")).toBe(false);
    expect(timingSafeStringEqual("abc123", "abc")).toBe(false);
    expect(timingSafeStringEqual(null, "abc")).toBe(false);

    const { GET, POST } = await import("@/app/api/webhooks/whatsapp/route");
    const badVerify = await GET(
      new Request(
        "http://127.0.0.1:3000/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=hello",
      ),
    );
    expect(badVerify.status).toBe(403);

    const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN || "studio_verify_token_2026";
    const goodVerify = await GET(
      new Request(
        `http://127.0.0.1:3000/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(expectedToken)}&hub.challenge=hello123`,
      ),
    );
    expect(goodVerify.status).toBe(200);
    expect(await goodVerify.text()).toBe("hello123");

    const hugeBody = "x".repeat(5 * 1024 * 1024 + 64);
    const hugeRes = await POST(
      new Request("http://127.0.0.1:3000/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: hugeBody,
      }),
    );
    expect(hugeRes.status).toBe(413);
  });

  it("evita loop de revalidação em /whatsapp, protege BotToggle e preserva flag sync no open", () => {
    const clientSrc = fs.readFileSync(
      path.join(process.cwd(), "app/(app)/app/[orgSlug]/whatsapp/whatsapp-client.tsx"),
      "utf8",
    );
    expect(clientSrc).toContain("didInitialHealthCheck");
    expect(clientSrc).toContain("useRef(false)");

    const toggleSrc = fs.readFileSync(
      path.join(process.cwd(), "components/whatsapp/bot-toggle.tsx"),
      "utf8",
    );
    expect(toggleSrc).toContain("try {");
    expect(toggleSrc).toContain("alternarBotAction");
    expect(toggleSrc).toContain("Não foi possível atualizar o bot agora");

    const gwSrc = fs.readFileSync(
      path.join(process.cwd(), "whatsapp-gateway", "gateway.js"),
      "utf8",
    );
    const openMatch = gwSrc.match(
      /else if \(connection === "open"\) \{([\s\S]*?)sock\.sendPresenceUpdate/,
    );
    expect(openMatch?.[1]).toBeTruthy();
    expect(openMatch?.[1]).not.toContain("receivedPendingNotifications = false");
  });

  it("bloqueia /api/chat e /api/whatsapp/inbox com HTTP 403 quando a licença está ausente ou inválida", async () => {
    mockGetLicenseStatus.mockReturnValueOnce({
      valid: false,
      machineId: "ATD-0000-0000-0000",
      reason: "Instalação ainda não ativada neste computador.",
    } as never);
    const { POST: chatPost } = await import("@/app/api/chat/route");
    const chatRes = await chatPost(
      new Request("http://127.0.0.1:3000/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(chatRes.status).toBe(403);

    mockGetLicenseStatus.mockReturnValueOnce({
      valid: false,
      machineId: "ATD-0000-0000-0000",
      reason: "Instalação ainda não ativada neste computador.",
    } as never);
    const { GET: inboxGet } = await import("@/app/api/whatsapp/inbox/route");
    const inboxRes = await inboxGet(
      new Request("http://127.0.0.1:3000/api/whatsapp/inbox?orgSlug=studio"),
    );
    expect(inboxRes.status).toBe(403);
  });
});
