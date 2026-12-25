"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgRole } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { recordSecurityAuditEvent } from "./audit-log";
import {
  anonymizeOrEraseDataSubject,
  type DataSubjectErasureSummary,
  type DataSubjectExportBundle,
  exportDataSubjectBundle,
  type LgpdRetentionPurgeSummary,
  runLgpdRetentionPurge,
} from "./lgpd";

const lgpdSettingsSchema = z.object({
  orgSlug: z.string().min(1),
  privacyNoticeEnabled: z.boolean(),
  privacyNoticeText: z.string().max(400).optional().default(""),
  dpoContact: z.string().max(160).optional().default(""),
  retentionMessagesDays: z.number().int().min(0).max(1825),
  retentionRunsDays: z.number().int().min(0).max(365),
});

const titularQuerySchema = z.object({
  orgSlug: z.string().min(1),
  phoneOrId: z.string().trim().min(8, "Informe um telefone (DDD + número) ou UUID válido").max(80),
  reason: z.string().trim().max(160).optional(),
  confirmErase: z.boolean().optional(),
});

export async function salvarConfiguracaoLgpdAction(
  input: z.infer<typeof lgpdSettingsSchema>,
): Promise<ActionResult> {
  try {
    const parsed = lgpdSettingsSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Configurações LGPD inválidas.",
      };
    }

    const { org, user } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();

    const msgDays =
      parsed.data.retentionMessagesDays === 0 ? 0 : Math.max(30, parsed.data.retentionMessagesDays);
    const runDays =
      parsed.data.retentionRunsDays === 0 ? 0 : Math.max(7, parsed.data.retentionRunsDays);

    await pool.query(
      `INSERT INTO public.owner_personal_settings (
         organization_id, lgpd_privacy_notice_enabled, lgpd_privacy_notice_text,
         lgpd_dpo_contact, lgpd_retention_messages_days, lgpd_retention_runs_days, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (organization_id) DO UPDATE SET
         lgpd_privacy_notice_enabled = EXCLUDED.lgpd_privacy_notice_enabled,
         lgpd_privacy_notice_text = EXCLUDED.lgpd_privacy_notice_text,
         lgpd_dpo_contact = EXCLUDED.lgpd_dpo_contact,
         lgpd_retention_messages_days = EXCLUDED.lgpd_retention_messages_days,
         lgpd_retention_runs_days = EXCLUDED.lgpd_retention_runs_days,
         updated_at = now()`,
      [
        org.id,
        parsed.data.privacyNoticeEnabled,
        parsed.data.privacyNoticeText.trim() || null,
        parsed.data.dpoContact.trim() || null,
        msgDays,
        runDays,
      ],
    );

    await recordSecurityAuditEvent({
      organizationId: org.id,
      actorUserId: user.id,
      actorType: "owner",
      eventType: "security.settings_updated",
      severity: "info",
      summary: `Políticas LGPD atualizadas (aviso=${parsed.data.privacyNoticeEnabled ? "on" : "off"}, retenção=${msgDays}d/${runDays}d).`,
    });

    revalidatePath(`/app/${parsed.data.orgSlug}/settings/seguranca`);
    return { ok: true };
  } catch (err) {
    logError("security.salvarConfiguracaoLgpdAction", err);
    return { ok: false, error: "Não foi possível salvar as configurações LGPD." };
  }
}

export async function exportarDadosTitularLgpdAction(
  input: z.infer<typeof titularQuerySchema>,
): Promise<ActionResult<DataSubjectExportBundle>> {
  try {
    const parsed = titularQuerySchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Informe o telefone do titular.",
      };
    }

    const { org, user } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();
    const bundle = await exportDataSubjectBundle({
      pool,
      organizationId: org.id,
      phoneOrId: parsed.data.phoneOrId,
      actorUserId: user.id,
    });
    revalidatePath(`/app/${parsed.data.orgSlug}/settings/seguranca`);
    return { ok: true, data: bundle };
  } catch (err) {
    logError("security.exportarDadosTitularLgpdAction", err);
    return { ok: false, error: "Não foi possível exportar os dados deste titular." };
  }
}

export async function anonimizarTitularLgpdAction(
  input: z.infer<typeof titularQuerySchema>,
): Promise<ActionResult<DataSubjectErasureSummary>> {
  try {
    const parsed = titularQuerySchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }
    if (!parsed.data.confirmErase) {
      return { ok: false, error: "Confirme a anonimização irreversível antes de continuar." };
    }

    const { org, user } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();
    const summary = await anonymizeOrEraseDataSubject({
      pool,
      organizationId: org.id,
      phoneOrId: parsed.data.phoneOrId,
      actorUserId: user.id,
      reason: parsed.data.reason,
    });
    revalidatePath(`/app/${parsed.data.orgSlug}/settings/seguranca`);
    revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    return { ok: true, data: summary };
  } catch (err) {
    logError("security.anonimizarTitularLgpdAction", err);
    return { ok: false, error: "Não foi possível anonimizar os dados deste titular." };
  }
}

export async function executarExpurgoRetencaoAgoraAction(input: {
  orgSlug: string;
}): Promise<ActionResult<LgpdRetentionPurgeSummary>> {
  try {
    const { org } = await requireOrgRole({
      orgSlug: input.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();
    const summary = await runLgpdRetentionPurge(pool, { forceOrgId: org.id });
    revalidatePath(`/app/${input.orgSlug}/settings/seguranca`);
    return { ok: true, data: summary };
  } catch (err) {
    logError("security.executarExpurgoRetencaoAgoraAction", err);
    return { ok: false, error: "Não foi possível executar o expurgo de retenção agora." };
  }
}
