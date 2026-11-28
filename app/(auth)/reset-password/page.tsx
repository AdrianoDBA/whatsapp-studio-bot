import { ResetForm } from "./reset-form";

export const metadata = { title: "Recuperar senha" };

export default function ResetPasswordPage() {
  const supaUrl = process.env.SUPABASE_URL ?? "";
  const isLocalSupabase = supaUrl.includes("127.0.0.1") || supaUrl.includes("localhost");

  return (
    <div className="space-y-6">
      <div className="space-y-1 text-center">
        <h1 className="font-semibold text-2xl">Recuperar senha</h1>
        <p className="text-muted-foreground text-sm">Te enviamos um link no email.</p>
      </div>
      <ResetForm localMailpitUrl={isLocalSupabase ? "http://127.0.0.1:44324" : null} />
    </div>
  );
}
