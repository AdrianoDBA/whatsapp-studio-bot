"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgMember, requireOrgRole } from "@/lib/auth/guards";
import { logError } from "@/lib/logger";
import { validateIcsCalendarUrl } from "@/lib/personal/ics-parser";
import { geocodeCity, getCurrentWeatherSummary, type WeatherSummary } from "@/lib/personal/weather";
import { encryptFieldValue } from "@/lib/security/field-crypto";
import { createClient } from "@/lib/supabase/server";
import { gatewayAuthHeaders, getGatewayUrl } from "@/lib/whatsapp/gateway-client";
import {
  extractBrazilianDdd,
  normalizeBrazilianPhone,
  normalizeContactNameForMatch,
  parseGoogleCsvContacts,
  parseVCardContacts,
} from "./import-parser";
import {
  classificarContatoRapidoSchema,
  excluirContatoSchema,
  importarContatosArquivoSchema,
  inferCategoryFromRelationshipLabel,
  salvarConfiguracaoPessoalSchema,
  salvarContatoSchema,
} from "./schema";

const GATEWAY_URL = getGatewayUrl();

export async function salvarContatoAction(
  input: z.input<typeof salvarContatoSchema>,
): Promise<ActionResult<{ id: string }>> {
  try {
    const parsed = salvarContatoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados do contato inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();
    const phoneDigits = normalizeBrazilianPhone(parsed.data.phone);
    if (phoneDigits.length < 8) {
      return { ok: false, error: "Número de telefone inválido. Inclua DDD + número." };
    }

    const inferredCat = inferCategoryFromRelationshipLabel(parsed.data.relationshipLabel);
    const effectiveCategory =
      parsed.data.category === "outro" && inferredCat ? inferredCat : parsed.data.category;

    const rowData = {
      organization_id: org.id,
      phone: phoneDigits,
      name: parsed.data.name,
      nickname: parsed.data.nickname?.trim() || null,
      category: effectiveCategory,
      relationship_label: parsed.data.relationshipLabel?.trim() || null,
      bot_mode: parsed.data.botMode,
      birthday: parsed.data.birthday ? parsed.data.birthday : null,
      personal_notes: parsed.data.personalNotes?.trim() || null,
      updated_at: new Date().toISOString(),
    };

    const propagateToUnclassifiedDuplicates = async (savedId: string) => {
      const isPersonal =
        effectiveCategory === "familiar" ||
        effectiveCategory === "amigo" ||
        effectiveCategory === "colega" ||
        parsed.data.botMode === "pessoal" ||
        parsed.data.botMode === "avisar_dono" ||
        Boolean(rowData.relationship_label);
      if (!isPersonal) return;

      const { data: siblings } = await supabase
        .from("contacts")
        .select("id, phone, name, category, bot_mode, relationship_label")
        .eq("organization_id", org.id)
        .eq("category", "outro")
        .eq("bot_mode", "comercial")
        .is("relationship_label", null)
        .neq("id", savedId);

      const savedDdd = extractBrazilianDdd(phoneDigits);
      const savedLast8 = phoneDigits.slice(-8);
      const savedNameNorm = normalizeContactNameForMatch(parsed.data.name);

      const duplicateIds = (siblings ?? [])
        .filter((s) => {
          const sLast8 = s.phone.replace(/\D/g, "").slice(-8);
          const sDdd = extractBrazilianDdd(normalizeBrazilianPhone(s.phone));
          const sameLast8SameDdd =
            savedLast8.length === 8 &&
            sLast8 === savedLast8 &&
            (!savedDdd || !sDdd || savedDdd === sDdd);
          const sameExactName =
            savedNameNorm.split(" ").filter(Boolean).length >= 2 &&
            normalizeContactNameForMatch(s.name) === savedNameNorm;
          return sameLast8SameDdd || sameExactName;
        })
        .map((s) => s.id);

      if (duplicateIds.length > 0) {
        await supabase
          .from("contacts")
          .update({
            category: effectiveCategory,
            relationship_label: rowData.relationship_label,
            nickname: rowData.nickname,
            bot_mode: parsed.data.botMode,
            birthday: rowData.birthday,
            personal_notes: rowData.personal_notes,
            updated_at: rowData.updated_at,
          })
          .in("id", duplicateIds)
          .eq("organization_id", org.id);
      }
    };

    if (parsed.data.contactId) {
      const { data, error } = await supabase
        .from("contacts")
        .update(rowData)
        .eq("id", parsed.data.contactId)
        .eq("organization_id", org.id)
        .select("id")
        .single();
      if (error || !data) {
        logError("contacts.update", error);
        return { ok: false, error: "Não foi possível atualizar o contato." };
      }
      await propagateToUnclassifiedDuplicates(data.id);
      revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
      revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
      return { ok: true, data: { id: data.id } };
    }

    const { data, error } = await supabase
      .from("contacts")
      .upsert({ ...rowData, source: "manual" }, { onConflict: "organization_id,phone" })
      .select("id")
      .single();

    if (error || !data) {
      logError("contacts.upsert", error);
      return { ok: false, error: "Não foi possível salvar o contato." };
    }

    await propagateToUnclassifiedDuplicates(data.id);
    revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    return { ok: true, data: { id: data.id } };
  } catch (err) {
    logError("contacts.salvarContatoAction", err);
    return { ok: false, error: "Erro ao salvar contato." };
  }
}

export async function excluirContatoAction(
  input: z.infer<typeof excluirContatoSchema>,
): Promise<ActionResult> {
  try {
    const parsed = excluirContatoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { error } = await supabase
      .from("contacts")
      .delete()
      .eq("id", parsed.data.contactId)
      .eq("organization_id", org.id);

    if (error) {
      logError("contacts.delete", error);
      return { ok: false, error: "Não foi possível remover o contato." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    return { ok: true };
  } catch (err) {
    logError("contacts.excluirContatoAction", err);
    return { ok: false, error: "Erro ao remover contato." };
  }
}

export async function classificarContatoRapidoAction(
  input: z.infer<typeof classificarContatoRapidoSchema>,
): Promise<ActionResult> {
  try {
    const parsed = classificarContatoRapidoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: "Dados inválidos para classificar contato." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();
    const phoneDigits = normalizeBrazilianPhone(parsed.data.phone);
    const last8 = phoneDigits.slice(-8);
    const incomingDdd = extractBrazilianDdd(phoneDigits);
    const relLabel = parsed.data.relationshipLabel?.trim() || null;
    const inferredCat = inferCategoryFromRelationshipLabel(relLabel);
    const effectiveCategory =
      parsed.data.category === "outro" && inferredCat ? inferredCat : parsed.data.category;

    const { data: matchingRows } =
      last8.length === 8
        ? await supabase
            .from("contacts")
            .select("id, phone")
            .eq("organization_id", org.id)
            .eq("phone_last8", last8)
        : { data: [] };

    const compatibleIds = (matchingRows ?? [])
      .filter((r) => {
        if (r.phone === phoneDigits) return true;
        const rDdd = extractBrazilianDdd(normalizeBrazilianPhone(r.phone));
        return !incomingDdd || !rDdd || incomingDdd === rDdd;
      })
      .map((r) => r.id);

    if (compatibleIds.length > 0) {
      const { error } = await supabase
        .from("contacts")
        .update({
          category: effectiveCategory,
          bot_mode: parsed.data.botMode,
          relationship_label: relLabel,
          updated_at: new Date().toISOString(),
        })
        .in("id", compatibleIds)
        .eq("organization_id", org.id);

      if (error) {
        logError("contacts.classificarRapidoUpdate", error);
        return { ok: false, error: "Erro ao atualizar classificação do contato." };
      }
    } else {
      const { error } = await supabase.from("contacts").upsert(
        {
          organization_id: org.id,
          phone: phoneDigits,
          name: parsed.data.name,
          category: effectiveCategory,
          bot_mode: parsed.data.botMode,
          relationship_label: relLabel,
          source: "manual",
          updated_at: new Date().toISOString(),
        },
        { onConflict: "organization_id,phone" },
      );

      if (error) {
        logError("contacts.classificarRapido", error);
        return { ok: false, error: "Erro ao atualizar classificação do contato." };
      }
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
    return { ok: true };
  } catch (err) {
    logError("contacts.classificarContatoRapidoAction", err);
    return { ok: false, error: "Erro ao classificar contato." };
  }
}

export async function sincronizarContatosWhatsAppAction({
  orgSlug,
}: {
  orgSlug: string;
}): Promise<ActionResult<{ imported: number; totalGateway: number }>> {
  try {
    const { org } = await requireOrgMember({ orgSlug });
    const supabase = await createClient();

    const { data: instances } = await supabase
      .from("whatsapp_instances")
      .select("session_key")
      .eq("organization_id", org.id);

    const sessionKeys = [...new Set([...(instances ?? []).map((i) => i.session_key), org.id])];
    const discovered = new Map<string, string>();

    for (const sk of sessionKeys) {
      try {
        const res = await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sk)}/contacts`, {
          headers: gatewayAuthHeaders(),
          cache: "no-store",
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) continue;
        const json = (await res.json()) as {
          ok?: boolean;
          contacts?: Array<{ phone?: string; name?: string; notify?: string }>;
        };
        for (const c of json.contacts ?? []) {
          const phone = normalizeBrazilianPhone(c.phone || "");
          const name = (c.name || c.notify || "").trim();
          if (phone.length >= 8 && name && !discovered.has(phone)) {
            discovered.set(phone, name);
          }
        }
      } catch {
        // Skip unreachable session
      }
    }

    // Also harvest contact names already recorded in conversations so the button
    // is helpful even on brand-new WhatsApp sessions before full history push.
    const { data: convRows } = await supabase
      .from("whatsapp_conversations")
      .select("contact_phone, contact_name")
      .eq("organization_id", org.id);

    for (const row of convRows ?? []) {
      const phone = normalizeBrazilianPhone(row.contact_phone || "");
      const name = (row.contact_name || "").trim();
      if (phone.length >= 8 && name && name !== "Cliente" && !discovered.has(phone)) {
        discovered.set(phone, name);
      }
    }

    if (discovered.size === 0) {
      return {
        ok: true,
        data: { imported: 0, totalGateway: 0 },
      };
    }

    const { data: existingRows } = await supabase
      .from("contacts")
      .select("phone")
      .eq("organization_id", org.id);
    const existingPhones = new Set<string>();
    const existingLast8Ddd = new Set<string>();
    for (const r of existingRows ?? []) {
      const norm = normalizeBrazilianPhone(r.phone);
      existingPhones.add(r.phone);
      existingPhones.add(norm);
      if (norm.length >= 8) {
        existingLast8Ddd.add(`${extractBrazilianDdd(norm) ?? ""}:${norm.slice(-8)}`);
      }
    }

    const toInsert = Array.from(discovered.entries())
      .filter(([phone]) => {
        const dddKey = `${extractBrazilianDdd(phone) ?? ""}:${phone.slice(-8)}`;
        return !existingPhones.has(phone) && !existingLast8Ddd.has(dddKey);
      })
      .map(([phone, name]) => ({
        organization_id: org.id,
        phone,
        name: name.slice(0, 120),
        category: "outro" as const,
        bot_mode: "comercial" as const,
        source: "whatsapp_sync" as const,
      }));

    if (toInsert.length > 0) {
      const { error } = await supabase.from("contacts").insert(toInsert);
      if (error) {
        logError("contacts.syncInsert", error);
        return { ok: false, error: "Erro ao salvar contatos sincronizados." };
      }
    }

    revalidatePath(`/app/${orgSlug}/contatos`);
    revalidatePath(`/app/${orgSlug}/conversas`);
    return {
      ok: true,
      data: { imported: toInsert.length, totalGateway: discovered.size },
    };
  } catch (err) {
    logError("contacts.sincronizarContatosWhatsAppAction", err);
    return { ok: false, error: "Erro ao sincronizar contatos do WhatsApp." };
  }
}

export async function importarContatosArquivoAction(
  input: z.infer<typeof importarContatosArquivoSchema>,
): Promise<ActionResult<{ imported: number; skipped: number }>> {
  try {
    const parsed = importarContatosArquivoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Arquivo inválido." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const lowerName = parsed.data.fileName.toLowerCase();
    const parsedContacts = lowerName.endsWith(".vcf")
      ? parseVCardContacts(parsed.data.content)
      : lowerName.endsWith(".csv")
        ? parseGoogleCsvContacts(parsed.data.content)
        : /BEGIN:VCARD/i.test(parsed.data.content)
          ? parseVCardContacts(parsed.data.content)
          : parseGoogleCsvContacts(parsed.data.content);

    if (parsedContacts.length === 0) {
      return {
        ok: false,
        error: "Nenhum contato com telefone válido foi encontrado nesse arquivo (.vcf ou .csv).",
      };
    }

    const { data: existingRows } = await supabase
      .from("contacts")
      .select("phone")
      .eq("organization_id", org.id);
    const existingPhones = new Set<string>();
    const existingLast8Ddd = new Set<string>();
    for (const r of existingRows ?? []) {
      const norm = normalizeBrazilianPhone(r.phone);
      existingPhones.add(r.phone);
      existingPhones.add(norm);
      if (norm.length >= 8) {
        existingLast8Ddd.add(`${extractBrazilianDdd(norm) ?? ""}:${norm.slice(-8)}`);
      }
    }

    const source = lowerName.endsWith(".vcf") ? "vcf_import" : "csv_import";
    const toInsert = parsedContacts
      .filter((c) => {
        const dddKey = `${extractBrazilianDdd(c.phone) ?? ""}:${c.phone.slice(-8)}`;
        return !existingPhones.has(c.phone) && !existingLast8Ddd.has(dddKey);
      })
      .map((c) => {
        const category = parsed.data.defaultCategory ?? c.suggestedCategory;
        const botMode =
          parsed.data.defaultBotMode ??
          (category === "familiar" || category === "colega" || category === "amigo"
            ? "pessoal"
            : "comercial");
        return {
          organization_id: org.id,
          phone: c.phone,
          name: c.name,
          category,
          bot_mode: botMode,
          birthday: c.birthday,
          personal_notes: c.personalNotes,
          source,
        };
      });

    if (toInsert.length > 0) {
      const { error } = await supabase.from("contacts").insert(toInsert);
      if (error) {
        logError("contacts.importInsert", error);
        return { ok: false, error: "Não foi possível gravar os contatos importados." };
      }
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    return {
      ok: true,
      data: {
        imported: toInsert.length,
        skipped: parsedContacts.length - toInsert.length,
      },
    };
  } catch (err) {
    logError("contacts.importarContatosArquivoAction", err);
    return { ok: false, error: "Erro ao importar arquivo de contatos." };
  }
}

export async function salvarConfiguracaoPessoalAction(
  input: z.input<typeof salvarConfiguracaoPessoalSchema>,
): Promise<ActionResult<{ cityName: string | null; weather: WeatherSummary | null }>> {
  try {
    const parsed = salvarConfiguracaoPessoalSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const icsRaw = parsed.data.icsCalendarUrl?.trim() || "";
    let normalizedIcsUrl: string | null = null;
    if (icsRaw) {
      const icsCheck = validateIcsCalendarUrl(icsRaw);
      if (!icsCheck.ok) {
        return {
          ok: false,
          error: icsCheck.error,
        };
      }
      normalizedIcsUrl = icsCheck.url.toString();
    }

    let resolvedCity = parsed.data.cityName?.trim() || null;
    let lat: number | null = null;
    let lon: number | null = null;
    let timezone = parsed.data.timezone?.trim() || "America/Sao_Paulo";

    if (resolvedCity) {
      const geo = await geocodeCity(resolvedCity);
      if (geo) {
        resolvedCity = geo.name;
        lat = geo.lat;
        lon = geo.lon;
        if (!parsed.data.timezone && geo.timezone) {
          timezone = geo.timezone;
        }
      }
    }

    const quickUntil =
      parsed.data.quickStatus !== "automatico" &&
      parsed.data.quickStatusMinutes &&
      parsed.data.quickStatusMinutes > 0
        ? new Date(Date.now() + parsed.data.quickStatusMinutes * 60_000).toISOString()
        : null;

    const { error } = await supabase.from("owner_personal_settings").upsert(
      {
        organization_id: org.id,
        owner_display_name: parsed.data.ownerDisplayName?.trim() || null,
        city_name: resolvedCity,
        city_lat: lat,
        city_lon: lon,
        timezone,
        ics_calendar_url: normalizedIcsUrl
          ? encryptFieldValue(normalizedIcsUrl, {
              organizationId: org.id,
              field: "ics_calendar_url",
            })
          : null,
        quick_status: parsed.data.quickStatus,
        quick_status_note: parsed.data.quickStatusNote?.trim() || null,
        quick_status_until: quickUntil,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id" },
    );

    if (error) {
      logError("contacts.savePersonalSettings", error);
      return { ok: false, error: "Erro ao salvar configurações da sua agenda pessoal." };
    }

    const weather = await getCurrentWeatherSummary({
      lat,
      lon,
      cityName: resolvedCity,
      timezone,
    });

    revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
    return { ok: true, data: { cityName: resolvedCity, weather } };
  } catch (err) {
    logError("contacts.salvarConfiguracaoPessoalAction", err);
    return { ok: false, error: "Erro ao salvar configurações pessoais." };
  }
}
