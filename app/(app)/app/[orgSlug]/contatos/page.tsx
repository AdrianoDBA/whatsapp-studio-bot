import { requireOrgMember } from "@/lib/auth/guards";
import { getCurrentWeatherSummary } from "@/lib/personal/weather";
import { decryptFieldValue } from "@/lib/security/field-crypto";
import { createClient } from "@/lib/supabase/server";
import { ContatosClient } from "./contatos-client";

type Props = { params: Promise<{ orgSlug: string }> };

export const metadata = { title: "Contatos & Modo Pessoal" };

export default async function ContatosPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org, role } = await requireOrgMember({ orgSlug });
  const canManageSettings = role === "owner" || role === "admin";

  const supabase = await createClient();
  const [{ data: contacts }, { data: settings }] = await Promise.all([
    supabase
      .from("contacts")
      .select("*")
      .eq("organization_id", org.id)
      .order("name", { ascending: true }),
    supabase
      .from("owner_personal_settings")
      .select("*")
      .eq("organization_id", org.id)
      .maybeSingle(),
  ]);

  const initialWeather = settings?.city_name
    ? await getCurrentWeatherSummary({
        lat: settings.city_lat,
        lon: settings.city_lon,
        cityName: settings.city_name,
        timezone: settings.timezone,
      })
    : null;

  const safeSettings = settings
    ? {
        ...settings,
        ics_calendar_url: decryptFieldValue(settings.ics_calendar_url, {
          organizationId: org.id,
          field: "ics_calendar_url",
        }),
      }
    : null;

  return (
    <ContatosClient
      orgSlug={orgSlug}
      orgName={org.name}
      initialContacts={contacts ?? []}
      initialSettings={safeSettings}
      initialWeather={initialWeather}
      canManageSettings={canManageSettings}
    />
  );
}
