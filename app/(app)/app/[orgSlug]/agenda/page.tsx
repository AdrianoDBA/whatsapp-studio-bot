import { requireOrgMember } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";
import { AgendaClient } from "./agenda-client";

type Props = { params: Promise<{ orgSlug: string }> };

export const metadata = { title: "Agenda & Reservas" };

export default async function AgendaPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org, role } = await requireOrgMember({ orgSlug });
  const podeEditarHorarios = role === "owner" || role === "admin";

  const supabase = await createClient();

  const [{ data: appointments }, { data: rules }, { data: blockedDates }] = await Promise.all([
    supabase
      .from("appointments")
      .select("*")
      .eq("organization_id", org.id)
      .order("scheduled_date", { ascending: true })
      .order("scheduled_time", { ascending: true })
      .limit(200),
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
  ]);

  return (
    <AgendaClient
      orgSlug={orgSlug}
      initialAppointments={appointments ?? []}
      initialRules={rules ?? []}
      initialBlockedDates={blockedDates ?? []}
      podeEditarHorarios={podeEditarHorarios}
    />
  );
}
