/**
 * Fast-fail network helpers for local/remote Supabase Auth and SSR calls.
 *
 * `@supabase/auth-js` retries thrown fetch errors (like ECONNREFUSED when
 * Docker/Supabase is starting or stopped) and HTTP 502/503/504 responses up to
 * 10 times with exponential backoff (~25.5 seconds per request!).
 *
 * Returning HTTP 500 JSON (which is outside `NETWORK_ERROR_CODES`) makes
 * `@supabase/auth-js` fail in milliseconds instead of stalling the UI for ~51s.
 */

export const SUPABASE_UNREACHABLE_CODE = "supabase_unreachable";

export function hasSupabaseAuthCookie(cookies: ReadonlyArray<{ name: string }>): boolean {
  return cookies.some((c) => c.name.startsWith("sb-"));
}

export function createFastFailFetch(timeoutMs = 2500): typeof fetch {
  return async (input, init) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;

    try {
      return await fetch(input, { ...init, signal });
    } catch {
      return new Response(
        JSON.stringify({
          message:
            "Banco de dados local indisponível. Verifique se o Docker Desktop e o Supabase estão rodando.",
          error: "supabase_unreachable",
          code: SUPABASE_UNREACHABLE_CODE,
        }),
        {
          status: 500,
          headers: {
            "content-type": "application/json",
            "x-supabase-unreachable": "1",
          },
        },
      );
    }
  };
}
