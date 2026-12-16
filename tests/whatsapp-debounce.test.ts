import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agendarRespostaComDebounce,
  clearWhatsAppDebounceForTests,
  getWhatsAppDebounceMs,
} from "@/lib/whatsapp/debounce";

describe("agendarRespostaComDebounce", () => {
  const origDebounceEnv = process.env.WHATSAPP_DEBOUNCE_MS;

  afterEach(() => {
    clearWhatsAppDebounceForTests();
    vi.useRealTimers();
    if (origDebounceEnv === undefined) {
      delete process.env.WHATSAPP_DEBOUNCE_MS;
    } else {
      process.env.WHATSAPP_DEBOUNCE_MS = origDebounceEnv;
    }
  });

  it("defaults getWhatsAppDebounceMs to 1000ms and respects env overrides", () => {
    delete process.env.WHATSAPP_DEBOUNCE_MS;
    expect(getWhatsAppDebounceMs()).toBe(1000);

    process.env.WHATSAPP_DEBOUNCE_MS = "2500";
    expect(getWhatsAppDebounceMs()).toBe(2500);

    process.env.WHATSAPP_DEBOUNCE_MS = "invalid";
    expect(getWhatsAppDebounceMs()).toBe(1000);

    process.env.WHATSAPP_DEBOUNCE_MS = "60000";
    expect(getWhatsAppDebounceMs()).toBe(15_000);
  });

  it("coalesces consecutive messages from the same contact into a single run", async () => {
    vi.useFakeTimers();
    const fn = vi.fn();

    agendarRespostaComDebounce("org1:55119999", 3500, () => fn("msg1"));
    vi.advanceTimersByTime(1500);
    agendarRespostaComDebounce("org1:55119999", 3500, () => fn("msg2"));
    vi.advanceTimersByTime(1500);
    agendarRespostaComDebounce("org1:55119999", 3500, () => fn("msg3"));

    vi.advanceTimersByTime(3400);
    expect(fn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(150);
    await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith("msg3");
  });

  it("keeps separate debounce timers for different contacts", async () => {
    vi.useFakeTimers();
    const fnA = vi.fn();
    const fnB = vi.fn();

    agendarRespostaComDebounce("org1:contatoA", 2000, fnA);
    agendarRespostaComDebounce("org1:contatoB", 2000, fnB);

    vi.advanceTimersByTime(2050);
    await Promise.resolve();

    expect(fnA).toHaveBeenCalledTimes(1);
    expect(fnB).toHaveBeenCalledTimes(1);
  });
});
