import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agendarRespostaComDebounce,
  cancelarDebounceWhatsApp,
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

  it("serializes runs per contact and coalesces messages arriving mid-flight", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    agendarRespostaComDebounce("org1:seq", 500, async () => {
      calls.push("start:1");
      await firstGate;
      calls.push("end:1");
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual(["start:1"]);

    // Two new messages arrive while first execution is still running -> should NOT overlap
    agendarRespostaComDebounce("org1:seq", 500, async () => {
      calls.push("run:stale");
    });
    agendarRespostaComDebounce("org1:seq", 500, async () => {
      calls.push("run:consolidated");
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(["start:1"]);

    // Release first run -> queued run fires shortly after and coalesces into 1
    releaseFirst();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual(["start:1", "end:1", "run:consolidated"]);

    // cancelarDebounceWhatsApp also cancels a mid-flight queued follow-up
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    agendarRespostaComDebounce("org1:cancel", 300, async () => {
      calls.push("start:cancel");
      await secondGate;
    });
    await vi.advanceTimersByTimeAsync(300);
    agendarRespostaComDebounce("org1:cancel", 300, async () => {
      calls.push("should-not-run");
    });
    expect(cancelarDebounceWhatsApp("org1:cancel")).toBe(true);
    releaseSecond();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).not.toContain("should-not-run");
  });
});
