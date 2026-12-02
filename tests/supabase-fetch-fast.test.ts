import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFastFailFetch,
  hasSupabaseAuthCookie,
  SUPABASE_UNREACHABLE_CODE,
} from "../lib/supabase/fetch-fast";

describe("lib/supabase/fetch-fast", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("detects Supabase sb-* auth cookies accurately", () => {
    expect(hasSupabaseAuthCookie([])).toBe(false);
    expect(hasSupabaseAuthCookie([{ name: "sidebar_state" }, { name: "theme" }])).toBe(false);
    expect(hasSupabaseAuthCookie([{ name: "sb-127-auth-token" }])).toBe(true);
    expect(hasSupabaseAuthCookie([{ name: "theme" }, { name: "sb-proj-auth-token.0" }])).toBe(true);
  });

  it("returns HTTP 500 JSON fast-fail response when fetch rejects with ECONNREFUSED", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const fastFetch = createFastFailFetch(500);
    const started = Date.now();
    const res = await fastFetch("http://127.0.0.1:44321/auth/v1/user");
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(200);
    expect(res.status).toBe(500);
    expect(res.headers.get("x-supabase-unreachable")).toBe("1");
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe(SUPABASE_UNREACHABLE_CODE);
  });
});
