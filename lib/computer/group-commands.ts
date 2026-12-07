import { systemPool } from "@/lib/automation/pg";
import { executarReceitaLocal } from "./executor";
import {
  type CommandLevel,
  executarAprovacaoPendente,
  rejeitarAprovacoesPendentes,
} from "./mac-commands";
import { getWorkspaceRoot, listAvailableScriptsInSandbox } from "./sandbox";

export type ParsedGroupSlashCommand =
  | { type: "help" }
  | { type: "status" }
  | { type: "list_recipes" }
  | { type: "run_recipe"; slug: string; params: Record<string, string | number | boolean> }
  | { type: "confirm"; code: string }
  | { type: "cancel" };

/**
 * Parses fast deterministic slash/confirmation commands inside authorized WhatsApp group rooms.
 * Returns `null` for natural-language requests so they fall through to the AI agent.
 */
export function parseGroupSlashCommand(rawText: string): ParsedGroupSlashCommand | null {
  const clean = rawText.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, "").trim();
  if (!clean) return null;

  const confirmMatch = clean.match(/^(?:\/?confirmar)\s+(\d{4})$/i);
  if (confirmMatch?.[1]) {
    return { type: "confirm", code: confirmMatch[1] };
  }

  if (/^\/?(cancelar|abortar)$/i.test(clean)) {
    return { type: "cancel" };
  }

  if (/^\/(ajuda|help|comandos)$/i.test(clean)) {
    return { type: "help" };
  }

  if (/^\/status$/i.test(clean)) {
    return { type: "status" };
  }

  if (/^\/(receitas|scripts|ferramentas)$/i.test(clean)) {
    return { type: "list_recipes" };
  }

  const runMatch = clean.match(/^\/rodar\s+([a-z0-9][a-z0-9_-]{1,47})(?:\s+(.+))?$/i);
  if (runMatch?.[1]) {
    const slug = runMatch[1].toLowerCase();
    const params: Record<string, string | number | boolean> = {};
    const argsStr = (runMatch[2] || "").trim();
    if (argsStr) {
      for (const token of argsStr.split(/\s+/)) {
        const eqIdx = token.indexOf("=");
        if (eqIdx <= 0) continue;
        const k = token.slice(0, eqIdx).trim();
        const v = token.slice(eqIdx + 1).trim();
        if (!/^[a-zA-Z0-9_-]{1,32}$/.test(k)) continue;
        if (v === "true") params[k] = true;
        else if (v === "false") params[k] = false;
        else if (/^-?\d+(\.\d+)?$/.test(v)) params[k] = Number(v);
        else params[k] = v;
      }
    }
    return { type: "run_recipe", slug, params };
  }

  return null;
}

function levelLabel(level: CommandLevel): string {
  if (level === 3) return "Nível 3 (Terminal Controlado + 2FA)";
  if (level === 2) return "Nível 2 (Diagnóstico + Scripts Sandbox)";
  return "Nível 1 (Receitas Pré-aprovadas)";
}

/**
 * Executes instant slash commands in an authorized WhatsApp command group without waiting for an LLM turn.
 */
export async function processarAtalhoGrupoWhatsApp(opts: {
  organizationId: string;
  channelId: string;
  channelCode: string;
  channelName: string;
  commandLevel: CommandLevel;
  agentId: string | null;
  agentName: string | null;
  text: string;
}): Promise<string | null> {
  const parsed = parseGroupSlashCommand(opts.text);
  if (!parsed) return null;

  const pool = systemPool();

  switch (parsed.type) {
    case "help": {
      return [
        `🖥️ *Sala de Comando: ${opts.channelName}* (${opts.channelCode})`,
        `• *Agente:* ${opts.agentName || "Guardião do Mac"}`,
        `• *Permissão:* ${levelLabel(opts.commandLevel)}`,
        "",
        "*Atalhos instantâneos:*",
        "• `/status` — Diagnóstico do Mac + Docker",
        "• `/receitas` — Lista receitas e scripts Python/Node",
        "• `/rodar <slug>` — Executa receita/script direto",
        "• `CONFIRMAR <4 dígitos>` — Aprova comando Nível 3",
        "• `/cancelar` — Cancela confirmações pendentes",
        "",
        "Você também pode pedir qualquer coisa em português natural (ou áudio)!",
      ].join("\n");
    }

    case "list_recipes": {
      const [recRes, scripts] = await Promise.all([
        pool.query<{ slug: string; name: string; category: string }>(
          `SELECT slug, name, category FROM public.local_task_recipes
           WHERE organization_id = $1 AND is_active = true
           ORDER BY category ASC, name ASC`,
          [opts.organizationId],
        ),
        listAvailableScriptsInSandbox(getWorkspaceRoot()).catch(() => []),
      ]);

      const lines = ["📋 *Receitas & Scripts disponíveis no Mac:*"];
      if (recRes.rows.length > 0) {
        lines.push("", "*Receitas cadastradas (use `/rodar <slug>`):*");
        for (const r of recRes.rows) {
          lines.push(`• \`${r.slug}\` — ${r.name}`);
        }
      }
      if (scripts.length > 0) {
        lines.push("", "*Scripts na pasta ~/AtendeAI-Workspace/scripts/:*");
        for (const s of scripts) {
          lines.push(`• \`${s.filename}\` (${s.runner === "python_script" ? "Python" : "Node"})`);
        }
      }
      if (recRes.rows.length === 0 && scripts.length === 0) {
        lines.push(
          "\nNenhuma receita instalada ainda. Abra Computador (Mac) no painel e clique em 'Instalar receitas prontas'.",
        );
      }
      return lines.join("\n");
    }

    case "status": {
      const [macRes, dockerRes] = await Promise.all([
        executarReceitaLocal({
          organizationId: opts.organizationId,
          recipeSlug: "mac-health-check",
          triggeredBy: "owner_whatsapp",
          agentId: opts.agentId,
          allowLocalComputerTasks: true,
          mode: "real",
          skipChannelNotification: true,
        }),
        executarReceitaLocal({
          organizationId: opts.organizationId,
          recipeSlug: "docker-status",
          triggeredBy: "owner_whatsapp",
          agentId: opts.agentId,
          allowLocalComputerTasks: true,
          mode: "real",
          skipChannelNotification: true,
        }),
      ]);

      const blocks: string[] = [];
      blocks.push(
        macRes.ok && !macRes.simulated
          ? macRes.stdout
          : `⚠️ mac-health-check: ${macRes.ok ? "" : macRes.error}`,
      );
      blocks.push(
        dockerRes.ok && !dockerRes.simulated
          ? dockerRes.stdout
          : `⚠️ docker-status: ${dockerRes.ok ? "" : dockerRes.error}`,
      );
      return blocks.join("\n\n");
    }

    case "run_recipe": {
      const outcome = await executarReceitaLocal({
        organizationId: opts.organizationId,
        recipeSlug: parsed.slug,
        params: parsed.params,
        triggeredBy: "owner_whatsapp",
        agentId: opts.agentId,
        allowLocalComputerTasks: true,
        mode: "real",
        skipChannelNotification: true,
      });
      if (!outcome.ok) {
        return `❌ *Falha ao executar \`${parsed.slug}\`*\n${outcome.error}`;
      }
      if (outcome.simulated) {
        return `✋ ${outcome.summary}`;
      }
      return `✅ *${outcome.recipeName}* (${(outcome.durationMs / 1000).toFixed(1)}s):\n\n${outcome.stdout || "(sem saída)"}`;
    }

    case "confirm": {
      const res = await executarAprovacaoPendente({
        organizationId: opts.organizationId,
        channelId: opts.channelId,
        confirmationCode: parsed.code,
      });
      return res.message;
    }

    case "cancel": {
      const count = await rejeitarAprovacoesPendentes({
        organizationId: opts.organizationId,
        channelId: opts.channelId,
      });
      return count > 0
        ? `🛑 ${count} comando(s) pendente(s) cancelado(s) nesta sala.`
        : "Não havia nenhum comando pendente aguardando confirmação aqui.";
    }
  }
}
