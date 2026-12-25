import { redactPiiAndSecrets } from "@/lib/security/pii-redactor";

/**
 * R3-INF-005: helper de log que NÃO serializa objetos completos do Supabase.
 * Loga só { code, message } e trunca message a 200 chars, aplicando redação
 * automática de PII e segredos (telefones, CPFs, emails, chaves e tokens).
 */
type ErrLike = { code?: string; message?: string } | Error | unknown;

export function logError(scope: string, err: ErrLike): void {
  if (err == null) {
    console.error(`[${scope}] error: <null>`);
    return;
  }
  const obj = err as { code?: string; message?: string; name?: string };
  const code = obj.code ?? obj.name ?? "unknown";
  const msg = redactPiiAndSecrets((obj.message ?? "").slice(0, 260)).slice(0, 220);
  console.error(`[${scope}] ${code}: ${msg}`);
}
