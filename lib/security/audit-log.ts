import { systemPool } from "@/lib/automation/pg";
import { redactPiiAndSecrets, sanitizeAuditMetadata } from "./pii-redactor";

export type SecurityAuditActorType = "owner" | "admin" | "system" | "webhook" | "contact";
export type SecurityAuditSeverity = "info" | "warn" | "critical";

export type SecurityAuditEventInput = {
  organizationId: string;
  actorUserId?: string | null;
  actorType: SecurityAuditActorType;
  eventType: string;
  severity?: SecurityAuditSeverity;
  targetRef?: string | null;
  summary: string;
  metadata?: Record<string, unknown> | null;
};

/**
 * Appends an immutable, sanitized event to `public.security_audit_logs`.
 * Fail-safe by design: logging errors never break the caller's pipeline.
 */
export async function recordSecurityAuditEvent(input: SecurityAuditEventInput): Promise<void> {
  try {
    const pool = systemPool();
    await pool.query(
      `INSERT INTO public.security_audit_logs (
         organization_id, actor_user_id, actor_type, event_type,
         severity, target_ref, summary, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        input.organizationId,
        input.actorUserId ?? null,
        input.actorType,
        input.eventType.slice(0, 80),
        input.severity ?? "info",
        input.targetRef ? redactPiiAndSecrets(input.targetRef).slice(0, 160) : null,
        redactPiiAndSecrets(input.summary).slice(0, 400),
        JSON.stringify(sanitizeAuditMetadata(input.metadata)),
      ],
    );
  } catch {
    // Audit logging must never crash webhook/request handling.
  }
}
