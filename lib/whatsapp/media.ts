import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText } from "ai";
import { DEFAULT_MODEL_ID } from "@/lib/ai/catalog";
import { withGeminiFreeFallback } from "@/lib/ai/rate-limit-guard";
import { resolveModel } from "@/lib/ai/resolve";
import { logError } from "@/lib/logger";
import { assertSafePublicHttpsUrl } from "@/lib/security/ssrf-guard";
import type { Database } from "@/types/supabase";

const META_MEDIA_HOST_SUFFIXES = [".fbsbx.com", ".fbcdn.net", ".facebook.com", ".whatsapp.net"];

export type WhatsAppIncomingMedia = {
  kind: "audio" | "image";
  mimeType: string;
  base64: string;
};

const MAX_MEDIA_BYTES = 6 * 1024 * 1024;
const MULTIMODAL_MODEL_ID = DEFAULT_MODEL_ID;

/**
 * Downloads media bytes from Meta Cloud API using a temporary media ID.
 */
export async function baixarMidiaMetaCloud(params: {
  mediaId: string;
  accessToken: string;
  kind: "audio" | "image";
}): Promise<WhatsAppIncomingMedia | null> {
  try {
    const metaRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(params.mediaId)}`,
      {
        headers: { Authorization: `Bearer ${params.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!metaRes.ok) return null;

    const metaJson = (await metaRes.json().catch(() => ({}))) as {
      url?: string;
      mime_type?: string;
    };
    if (!metaJson.url) return null;

    const urlCheck = await assertSafePublicHttpsUrl(metaJson.url, {
      allowedHostSuffixes: META_MEDIA_HOST_SUFFIXES,
    });
    if (!urlCheck.ok) {
      logError("whatsapp.media.ssrfBlocked", new Error(urlCheck.error));
      return null;
    }

    const mime = (metaJson.mime_type || "").toLowerCase();
    const mimeAllowed =
      params.kind === "audio"
        ? !mime || mime.startsWith("audio/")
        : !mime ||
          mime === "image/jpeg" ||
          mime === "image/png" ||
          mime === "image/webp" ||
          mime === "image/gif";
    if (!mimeAllowed) return null;

    const binRes = await fetch(urlCheck.url.toString(), {
      headers: { Authorization: `Bearer ${params.accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!binRes.ok) return null;

    const buf = Buffer.from(await binRes.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_MEDIA_BYTES) return null;

    return {
      kind: params.kind,
      mimeType: metaJson.mime_type || (params.kind === "audio" ? "audio/ogg" : "image/jpeg"),
      base64: buf.toString("base64"),
    };
  } catch (err) {
    logError("whatsapp.media.downloadMeta", err);
    return null;
  }
}

/**
 * Uses Gemini (free tier default, multimodal native) to transcribe incoming
 * WhatsApp voice notes or describe images/receipts in clear Portuguese.
 */
export async function entenderMidiaWhatsApp(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  media: WhatsAppIncomingMedia;
  caption?: string;
}): Promise<string> {
  const { media, caption } = params;
  const fallbackLabel =
    media.kind === "audio"
      ? "[Áudio recebido — configure a chave gratuita do Gemini em Integrações para transcrever]"
      : caption?.trim()
        ? `[Imagem recebida com legenda: "${caption.trim()}"]`
        : "[Imagem recebida]";

  try {
    const bytes = Buffer.from(media.base64, "base64");
    if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) {
      return fallbackLabel;
    }

    const resolved = await resolveModel({
      modelId: MULTIMODAL_MODEL_ID,
      organizationId: params.organizationId,
      supabase: params.supabase,
    });

    const promptText =
      media.kind === "audio"
        ? "Transcreva fielmente em português o áudio enviado pelo cliente no WhatsApp. Retorne apenas a transcrição limpa, sem comentários extras."
        : [
            "Descreva em português de forma objetiva e útil para um atendente o conteúdo desta imagem enviada pelo cliente no WhatsApp.",
            "Se houver textos visíveis, valores, datas ou dados de comprovante/referência, transcreva-os claramente.",
            caption?.trim() ? `Legenda enviada junto: "${caption.trim()}"` : "",
          ]
            .filter(Boolean)
            .join(" ");

    const mediaPart =
      media.kind === "audio"
        ? {
            type: "file" as const,
            data: bytes,
            mediaType: media.mimeType || "audio/ogg",
          }
        : {
            type: "image" as const,
            image: bytes,
            mediaType: media.mimeType || "image/jpeg",
          };

    const fallbackRes = await withGeminiFreeFallback({
      initialModel: resolved,
      organizationId: params.organizationId,
      supabase: params.supabase,
      execute: async (candidate) =>
        generateText({
          model: candidate.model,
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: promptText }, mediaPart],
            },
          ],
          maxOutputTokens: 600,
          abortSignal: AbortSignal.timeout(20_000),
        }),
    });

    const extracted = fallbackRes.result.text.trim();
    if (!extracted) return fallbackLabel;

    if (media.kind === "audio") {
      return `[Áudio transcrito]: "${extracted}"`;
    }
    return caption?.trim()
      ? `[Imagem enviada — legenda: "${caption.trim()}"] Conteúdo da imagem: ${extracted}`
      : `[Imagem enviada]: ${extracted}`;
  } catch (err) {
    logError("whatsapp.media.geminiUnderstand", err);
    return fallbackLabel;
  }
}
