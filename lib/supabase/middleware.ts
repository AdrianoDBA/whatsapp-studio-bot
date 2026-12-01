import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { supabaseAnonKey, supabaseUrl } from "@/lib/env";
import type { Database } from "@/types/supabase";

const IS_PROD = process.env.NODE_ENV === "production";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient<Database>(supabaseUrl(), supabaseAnonKey(), {
    global: {
      fetch: async (input, init) => {
        const timeout = AbortSignal.timeout(4000);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
        return fetch(input, { ...init, signal });
      },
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
          // M-3: força secure + sameSite=Lax em prod, mesmo que Supabase
          // SSR não passe explicit. Em dev (localhost) mantém defaults
          // (secure=false) pra não quebrar HTTP local.
          const hardened = IS_PROD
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
