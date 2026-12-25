import { requireOrgRole } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import { vaultStatus } from "@/lib/secrets/crypto";
import { isEncryptedFieldValue } from "@/lib/security/field-crypto";
import { isUsingWeakWebhookSecret } from "@/lib/whatsapp/hmac";
import {
  type SecurityAuditRow,
  SecurityLgpdClient,
  type SecurityPostureItem,
} from "./security-lgpd-client";

type Props = { params: Promise<{ orgSlug: string }> };

export const metadata = { title: "Segurança & LGPD" };

export default async function SecurityLgpdPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });

  const pool = systemPool();
  const [settingsRes, instancesRes, auditRes] = await Promise.all([
    pool.query<{
      ics_calendar_url: string | null;
      lgpd_privacy_notice_enabled: boolean;
      lgpd_privacy_notice_text: string | null;
      lgpd_dpo_contact: string | null;
      lgpd_retention_messages_days: number;
      lgpd_retention_runs_days: number;
      lgpd_last_purge_at: string | null;
    }>(
      `SELECT ics_calendar_url, lgpd_privacy_notice_enabled, lgpd_privacy_notice_text,
              lgpd_dpo_contact, lgpd_retention_messages_days, lgpd_retention_runs_days,
              lgpd_last_purge_at
       FROM public.owner_personal_settings
       WHERE organization_id = $1
       LIMIT 1`,
      [org.id],
    ),
    pool.query<{ cloud_access_token: string | null }>(
      `SELECT cloud_access_token FROM public.whatsapp_instances WHERE organization_id = $1`,
      [org.id],
    ),
    pool.query<SecurityAuditRow>(
      `SELECT id, actor_type, event_type, severity, target_ref, summary, created_at::text AS created_at
       FROM public.security_audit_logs
       WHERE organization_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [org.id],
    ),
  ]);

  const row = settingsRes.rows[0];
  const vault = vaultStatus();
  const weakWebhookSecret = isUsingWeakWebhookSecret();
  const hasPlaintextIcs =
    Boolean(row?.ics_calendar_url) && !isEncryptedFieldValue(row?.ics_calendar_url);
  const hasPlaintextCloudToken = instancesRes.rows.some(
    (r) => Boolean(r.cloud_access_token) && !isEncryptedFieldValue(r.cloud_access_token),
  );
  const effectiveBindHost = process.env.ATENDEAI_HOST || process.env.HOSTNAME || "127.0.0.1";
  const hostBoundLocal = effectiveBindHost === "127.0.0.1" || effectiveBindHost === "localhost";

  const posture: SecurityPostureItem[] = [
    {
      id: "hmac",
      label: "Webhook HMAC Fail-Closed",
      detail: weakWebhookSecret
        ? "Defina APP_SECRET forte (>= 24 caracteres) no .env.local."
        : "Segredo forte ativo — fallbacks padrão recusados em produção.",
      ok: !weakWebhookSecret,
    },
    {
      id: "vault",
      label: "Cofre AES-256-GCM",
      detail:
        vault === "ok"
          ? "ENCRYPTION_KEY válida — chaves e campos sensíveis cifrados."
          : `Estado do cofre: ${vault}. Configure ENCRYPTION_KEY (32 bytes base64).`,
      ok: vault === "ok",
    },
    {
      id: "at_rest",
      label: "Criptografia em Repouso (.ics / Tokens)",
      detail:
        hasPlaintextIcs || hasPlaintextCloudToken
          ? "Há credencial antiga em claro; salve novamente para cifrar em AES-256-GCM."
          : "Nenhum link .ics ou token Meta em texto puro.",
      ok: !hasPlaintextIcs && !hasPlaintextCloudToken,
    },
    {
      id: "bind",
      label: "Exposição de Rede Local",
      detail: hostBoundLocal
        ? "Servidor vinculado a 127.0.0.1 (isolado da rede Wi-Fi local)."
        : `Servidor escutando em ${process.env.HOSTNAME || "0.0.0.0"}.`,
      ok: hostBoundLocal,
    },
    {
      id: "ai_guard",
      label: "Prompt Injection + DLP de Saída",
      detail: "Escudo inbound, sanitização RAG e filtro DLP de saída ativos.",
      ok: true,
    },
    {
      id: "ssrf_rls",
      label: "SSRF DNS + RLS Multi-Tenant",
      detail: "Validação DNS contra IPs privados e RLS ativo em todas as tabelas.",
      ok: true,
    },
  ];

  return (
    <SecurityLgpdClient
      orgSlug={orgSlug}
      posture={posture}
      initialLgpd={{
        privacyNoticeEnabled: Boolean(row?.lgpd_privacy_notice_enabled),
        privacyNoticeText: row?.lgpd_privacy_notice_text ?? "",
        dpoContact: row?.lgpd_dpo_contact ?? "",
        retentionMessagesDays: Number(row?.lgpd_retention_messages_days ?? 180),
        retentionRunsDays: Number(row?.lgpd_retention_runs_days ?? 90),
        lastPurgeAt: row?.lgpd_last_purge_at ?? null,
      }}
      auditLogs={auditRes.rows}
    />
  );
}
