import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  agente_slug: z
    .string()
    .min(2)
    .max(60)
    .describe(
      "Slug do agente especialista de destino (consulte `equipe_agentes_disponiveis` no contexto).",
    ),
  telefone_contato: z
    .string()
    .min(5)
    .max(40)
    .describe("Telefone/WhatsApp do cliente atual (`contato_telefone` do contexto)."),
  motivo: z.string().min(2).max(300).describe("Motivo da transferência para o outro agente."),
  resumo_contexto: z
    .string()
    .max(500)
    .optional()
    .describe("Resumo rápido do que já foi conversado para o próximo agente continuar bem."),
});

export const transferirAgente = defineTool({
  id: "transferir-agente",
  label: "Transferir para Outro Agente",
  description:
    "Transfere uma conversa ativa no WhatsApp para outro agente especialista da equipe deste número (ex: de Secretária para Vendas, Suporte ou Financeiro), mantendo o mesmo número e já assumindo na mesma resposta.",
  inputSchema,
  execute: async (input, ctx) => {
    const { data: activeAgents, error: agentsErr } = await ctx.db
      .from("agents")
      .select()
      .eq("status", "active");

    if (agentsErr || !activeAgents) {
      return falhaDeFerramenta("Não consegui consultar a lista de agentes da equipe.");
    }

    const phoneDigits = input.telefone_contato.replace(/\D/g, "") || input.telefone_contato.trim();
    const { data: convs, error: convErr } = await ctx.db
      .from("whatsapp_conversations")
      .select()
      .eq("contact_phone", phoneDigits)
      .limit(1);

    const conv = !convErr ? (convs?.[0] ?? null) : null;

    let eligibleAgents = activeAgents;
    if (conv?.instance_id) {
      const { data: teamBindings } = await ctx.db
        .from("whatsapp_instance_agents")
        .select()
        .eq("instance_id", conv.instance_id)
        .eq("is_enabled", true);

      if (teamBindings && teamBindings.length > 0) {
        const teamAgentIds = new Set(teamBindings.map((b) => b.agent_id));
        const scoped = activeAgents.filter((a) => teamAgentIds.has(a.id));
        if (scoped.length > 0) {
          eligibleAgents = scoped;
        }
      }
    }

    const targetSlug = input.agente_slug.trim().toLowerCase();
    const targetAgent = eligibleAgents.find((a) => a.slug.toLowerCase() === targetSlug);

    if (!targetAgent) {
      const slugsDisponiveis = eligibleAgents
        .filter((a) => a.slug !== ctx.agentSlug)
        .map((a) => `${a.slug} (${a.name})`)
        .join(", ");
      return falhaDeFerramenta(
        slugsDisponiveis
          ? `Agente "${input.agente_slug}" não encontrado ou fora da equipe ativa deste número. Agentes disponíveis: ${slugsDisponiveis}.`
          : "Não há outros agentes ativos na equipe deste número para transferir.",
      );
    }

    if (!conv) {
      return falhaDeFerramenta(
        `Conversa com telefone "${phoneDigits}" não encontrada na Inbox do WhatsApp.`,
      );
    }

    const resumoClean = input.resumo_contexto?.trim()
      ? `${input.motivo.trim()} — ${input.resumo_contexto.trim()}`
      : input.motivo.trim();

    const timestamp = new Date().toLocaleString("pt-BR");
    const handoffLine = `[Transferência ${timestamp}: ${ctx.agentSlug} → ${targetAgent.slug}] Motivo: ${input.motivo.trim()}${
      input.resumo_contexto?.trim() ? ` | Resumo: ${input.resumo_contexto.trim()}` : ""
    }`;
    const updatedNotes = conv.lead_notes ? `${conv.lead_notes}\n${handoffLine}` : handoffLine;

    const { error: updErr } = await ctx.db
      .from("whatsapp_conversations")
      .update({
        active_agent_id: targetAgent.id,
        active_agent_assigned_at: new Date().toISOString(),
        handoff_summary: resumoClean.slice(0, 600),
        lead_notes: updatedNotes.slice(0, 2000),
        updated_at: new Date().toISOString(),
      })
      .eq("id", conv.id);

    if (updErr) {
      return falhaDeFerramenta("Falha ao atualizar o agente responsável pela conversa.");
    }

    await ctx.db.from("agent_records").insert({
      agent_id: targetAgent.id,
      conversation_id: conv.id,
      record_type: "anotacao",
      title: `Transferência para ${targetAgent.name}`,
      contact_name: conv.contact_name,
      contact_phone: conv.contact_phone,
      summary: resumoClean.slice(0, 500),
      data: {
        origem_slug: ctx.agentSlug,
        destino_slug: targetAgent.slug,
      },
      status: "aberto",
    });

    return {
      transferred: true,
      sucesso: true,
      agente_destino_id: targetAgent.id,
      agente_destino: targetAgent.name,
      agente_slug: targetAgent.slug,
      motivo: input.motivo.trim(),
      resumo_contexto: resumoClean,
      mensagem: `Conversa transferida com sucesso para ${targetAgent.name} (@${targetAgent.slug}).`,
    };
  },
});
