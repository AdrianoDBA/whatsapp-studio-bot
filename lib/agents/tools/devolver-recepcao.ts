/**
 * FERRAMENTA — "devolver-recepcao"
 *
 * Allows a specialist agent to conclude its topic cleanly and return the
 * WhatsApp conversation to the instance's entry/reception agent so future
 * messages from the contact start at reception again.
 *
 * ⚠️ PURE FILE: import ONLY `zod` and `../define-tool`.
 */
import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  telefone_contato: z
    .string()
    .min(5)
    .max(40)
    .describe("Telefone/WhatsApp do cliente atual (`contato_telefone` do contexto)."),
  resumo_conclusao: z
    .string()
    .min(2)
    .max(500)
    .describe(
      "Resumo objetivo do que foi resolvido com o cliente antes de devolver a conversa para a recepção.",
    ),
});

export const devolverRecepcao = defineTool({
  id: "devolver-recepcao",
  label: "Devolver para Recepção",
  description:
    "Encerra a etapa atual do especialista e devolve a conversa para o agente de recepção/entrada do número quando o assunto específico já foi concluído.",
  inputSchema,
  execute: async (input, ctx) => {
    const phoneDigits = input.telefone_contato.replace(/\D/g, "") || input.telefone_contato.trim();
    const { data: convs, error: convErr } = await ctx.db
      .from("whatsapp_conversations")
      .select()
      .eq("contact_phone", phoneDigits)
      .limit(1);

    let conv = !convErr ? (convs?.[0] ?? null) : null;
    if (!conv && phoneDigits.length >= 8) {
      const targetLast8 = phoneDigits.slice(-8);
      const { data: recentConvs } = await ctx.db.from("whatsapp_conversations").select().limit(50);
      conv =
        recentConvs?.find(
          (c) =>
            String(c.contact_phone || "")
              .replace(/\D/g, "")
              .slice(-8) === targetLast8,
        ) ?? null;
    }

    if (!conv) {
      return falhaDeFerramenta(
        `Conversa com telefone "${phoneDigits}" não encontrada na Inbox do WhatsApp.`,
      );
    }

    let entryAgentId: string | null = null;
    let entryAgentName = "Recepção";

    if (conv.instance_id) {
      const { data: entryBindings } = await ctx.db
        .from("whatsapp_instance_agents")
        .select()
        .eq("instance_id", conv.instance_id)
        .eq("role", "entry")
        .eq("is_enabled", true)
        .limit(1);

      entryAgentId = entryBindings?.[0]?.agent_id ?? null;

      if (!entryAgentId) {
        const { data: instRows } = await ctx.db
          .from("whatsapp_instances")
          .select()
          .eq("id", conv.instance_id)
          .limit(1);
        entryAgentId = instRows?.[0]?.agent_id ?? null;
      }
    }

    const { data: activeAgents } = await ctx.db.from("agents").select().eq("status", "active");

    const entryAgent =
      (entryAgentId ? activeAgents?.find((a) => a.id === entryAgentId) : null) ??
      activeAgents?.find((a) => a.slug === "atendimento") ??
      activeAgents?.[0] ??
      null;

    if (!entryAgent) {
      return falhaDeFerramenta(
        "Não encontrei um agente de recepção ativo para devolver a conversa.",
      );
    }

    entryAgentId = entryAgent.id;
    entryAgentName = entryAgent.name;

    const timestamp = new Date().toLocaleString("pt-BR");
    const handoffLine = `[Devolução à Recepção ${timestamp}: ${ctx.agentSlug} → ${entryAgent.slug}] Resumo: ${input.resumo_conclusao.trim()}`;
    const updatedNotes = conv.lead_notes ? `${conv.lead_notes}\n${handoffLine}` : handoffLine;

    const { error: updErr } = await ctx.db
      .from("whatsapp_conversations")
      .update({
        active_agent_id: entryAgentId,
        active_agent_assigned_at: new Date().toISOString(),
        handoff_summary: input.resumo_conclusao.trim(),
        lead_notes: updatedNotes.slice(0, 2000),
        updated_at: new Date().toISOString(),
      })
      .eq("id", conv.id);

    if (updErr) {
      return falhaDeFerramenta("Falha ao devolver a conversa para a recepção.");
    }

    await ctx.db.from("agent_records").insert({
      agent_id: entryAgentId,
      conversation_id: conv.id,
      record_type: "anotacao",
      title: `Retorno para ${entryAgentName}`,
      contact_name: conv.contact_name,
      contact_phone: conv.contact_phone,
      summary: input.resumo_conclusao.trim(),
      data: {
        origem_slug: ctx.agentSlug,
        destino_slug: entryAgent.slug,
        tipo: "devolucao_recepcao",
      },
      status: "concluido",
    });

    return {
      returnedToReception: true,
      agente_recepcao_id: entryAgentId,
      agente_recepcao_slug: entryAgent.slug,
      agente_recepcao_nome: entryAgentName,
      mensagem: `Conversa devolvida para ${entryAgentName}. Os próximos atendimentos voltarão pela recepção.`,
    };
  },
});
