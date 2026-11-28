import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getCurrentUser } from "@/lib/auth/guards";
import { SignUpForm } from "./signup-form";

export const metadata = { title: "Criar conta" };

export default async function SignUpPage() {
  const user = await getCurrentUser();
  if (user) redirect("/onboarding");

  const supaUrl = process.env.SUPABASE_URL ?? "";
  const isLocalSupabase = supaUrl.includes("127.0.0.1") || supaUrl.includes("localhost");

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <span className="label-mono">/ signup</span>
        <h1 className="font-semibold text-3xl tracking-tight">Bora começar</h1>
        <p className="text-muted-foreground text-sm">
          Crie sua conta — em segundos você tá dentro.
        </p>
      </div>
      <Suspense fallback={null}>
        <SignUpForm localMailpitUrl={isLocalSupabase ? "http://127.0.0.1:44324" : null} />
      </Suspense>
    </div>
  );
}
