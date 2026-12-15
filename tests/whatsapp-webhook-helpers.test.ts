import { describe, expect, it } from "vitest";
import {
  normalizeContactPhone,
  parseIncomingWebhookPayload,
  phonesMatchForOwner,
  sanitizePauseMinutes,
} from "../lib/whatsapp/webhook/helpers";

describe("lib/whatsapp/webhook/helpers", () => {
  it("normalizes JID and phone values cleanly", () => {
    expect(normalizeContactPhone("5511999990001@s.whatsapp.net")).toBe("5511999990001");
    expect(normalizeContactPhone("5511999990001:4@s.whatsapp.net")).toBe("5511999990001");
    expect(normalizeContactPhone("249100000000001@lid")).toBe("249100000000001");
  });

  it("matches owner phones on exact digits and 10-digit suffix", () => {
    expect(phonesMatchForOwner("5511999990001", "+55 (11) 99999-0001")).toBe(true);
    expect(phonesMatchForOwner("5511999990001", "5511999990002")).toBe(false);
    expect(phonesMatchForOwner("1199990001", "551199990001")).toBe(true);
    expect(phonesMatchForOwner("12345", "12345")).toBe(false);
  });

  it("clamps pause minutes within [0, 10080] with 120 default", () => {
    expect(sanitizePauseMinutes(undefined)).toBe(120);
    expect(sanitizePauseMinutes(Number.NaN)).toBe(120);
    expect(sanitizePauseMinutes(-5)).toBe(0);
    expect(sanitizePauseMinutes(45.8)).toBe(45);
    expect(sanitizePauseMinutes(99999)).toBe(10080);
  });

  it("parses Baileys and Meta Cloud API payloads into normalized fields", () => {
    const baileys = parseIncomingWebhookPayload({
      from: "5511999990002@s.whatsapp.net",
      resolvedPhone: "5511999990002",
      text: "Olá, gostaria de orçamento",
      sessionId: "sessao-demo",
      name: "Contato Teste",
      is_group: false,
      from_me: false,
    });
    expect(baileys.from).toBe("5511999990002@s.whatsapp.net");
    expect(baileys.incomingText).toBe("Olá, gostaria de orçamento");
    expect(baileys.isCloudApi).toBe(false);
    expect(baileys.senderName).toBe("Contato Teste");

    const cloud = parseIncomingWebhookPayload({
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "100020003000" },
                contacts: [{ profile: { name: "Cliente Cloud" } }],
                messages: [
                  {
                    from: "5511999990003",
                    id: "wamid-123",
                    type: "text",
                    text: { body: "Bom dia!" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(cloud.isCloudApi).toBe(true);
    expect(cloud.from).toBe("5511999990003");
    expect(cloud.sessionId).toBe("100020003000");
    expect(cloud.incomingText).toBe("Bom dia!");
  });
});
