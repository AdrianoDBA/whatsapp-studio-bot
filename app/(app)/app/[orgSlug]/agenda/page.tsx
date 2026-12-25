import { requireOrgMember } from "@/lib/auth/guards";
import { decryptFieldValue } from "@/lib/security/field-crypto";
import { createClient } from "@/lib/supabase/server";
import { AgendaClient } from "./agenda-client";

type Props = { params: Promise<{ orgSlug: string }> };

export const metadata = { title: "Agenda & Registros" };

export default async function AgendaPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org, role } = await requireOrgMember({ orgSlug });
  const podeEditarHorarios = role === "owner" || role === "admin";

  const supabase = await createClient();

  const [
    { data: appointments },
    { data: agentRecords },
    { data: agents },
    { data: rules },
    { data: blockedDates },
    { data: ownerSettings },
    { data: notifyInstances },
  ] = await Promise.all([
    supabase
      .from("appointments")
      .select("*")
      .eq("organization_id", org.id)
      .order("scheduled_date", { ascending: true })
      .order("scheduled_time", { ascending: true })
      .limit(200),
    supabase
      .from("agent_records")
      .select("*")
      .eq("organization_id", org.id)
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("agents")
      .select("id, name, slug")
      .eq("organization_id", org.id)
      .order("name", { ascending: true }),
    supabase
      .from("availability_rules")
      .select("*")
      .eq("organization_id", org.id)
      .order("day_of_week", { ascending: true }),
    supabase
      .from("blocked_dates")
      .select("*")
      .eq("organization_id", org.id)
      .order("blocked_date", { ascending: true }),
    supabase
      .from("owner_personal_settings")
      .select(
        "owner_reminders_enabled, owner_reminder_minutes, owner_morning_briefing_enabled, owner_morning_briefing_time, ics_calendar_url, use_macos_calendar",
      )
      .eq("organization_id", org.id)
      .maybeSingle(),
    supabase
      .from("whatsapp_instances")
      .select("owner_notify_phone")
      .eq("organization_id", org.id)
      .not("owner_notify_phone", "is", null)
      .limit(1),
  ]);

  const initialOwnerSettings = {
    ownerRemindersEnabled: ownerSettings?.owner_reminders_enabled ?? true,
    ownerReminderMinutes: Array.isArray(ownerSettings?.owner_reminder_minutes)
      ? ownerSettings.owner_reminder_minutes
      : [60, 15],
    ownerMorningBriefingEnabled: ownerSettings?.owner_morning_briefing_enabled ?? true,
    ownerMorningBriefingTime: ownerSettings?.owner_morning_briefing_time ?? "08:00",
    icsCalendarUrl:
      decryptFieldValue(ownerSettings?.ics_calendar_url, {
        organizationId: org.id,
        field: "ics_calendar_url",
      }) ?? "",
    useMacosCalendar: ownerSettings?.use_macos_calendar ?? false,
  };

  return (
    <AgendaClient
      orgSlug={orgSlug}
      initialAppointments={appointments ?? []}
      initialRecords={agentRecords ?? []}
      agents={agents ?? []}
      initialRules={rules ?? []}
      initialBlockedDates={blockedDates ?? []}
      podeEditarHorarios={podeEditarHorarios}
      initialOwnerSettings={initialOwnerSettings}
      hasOwnerNotifyPhone={Boolean(notifyInstances?.[0]?.owner_notify_phone?.trim())}
    />
  );
}
