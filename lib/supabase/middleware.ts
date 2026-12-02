import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { supabaseAnonKey, supabaseUrl } from "@/lib/env";
import type { Database } from "@/types/supabase";
import { createFastFailFetch, hasSupabaseAuthCookie } from "./fetch-fast";

const IS_PROD = process.env.NODE_ENV === "production";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  // Fast-path: without any Supabase auth cookie there is no session to refresh.
  if (!hasSupabaseAuthCookie(request.cookies.getAll())) {
    return { supabaseResponse, user: null };
  }

  const isHttps =
    request.nextUrl.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";

  const supabase = createServerClient<Database>(supabaseUrl(), supabaseAnonKey(), {
    global: {
      fetch: createFastFailFetch(2500),
    },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        supabaseResponse = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          // Only set `secure: true` under HTTPS so `next start` on http://localhost works cleanly.
          const hardened =
            IS_PROD && isHttps
              ? {
                  ...options,
                  secure: true,
                  sameSite: options?.sameSite ?? "lax",
                  httpOnly: options?.httpOnly ?? true,
                }
              : options;
          supabaseResponse.cookies.set(name, value, hardened);
        }
      },
    },
  });

  let user: Awaited<ReturnType<typeof supabase.auth.getUser>>["data"]["user"] = null;
  try {
    const { data } = await supabase.auth.getUser();
    user = data.user;
  } catch {
    user = null;
  }

  return { supabaseResponse, user };
}
