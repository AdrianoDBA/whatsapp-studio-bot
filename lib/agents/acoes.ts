/**
 * `ctx.acao` — A ÚNICA PORTA PRA AGIR.
 *
 * A ideia em uma frase: **agir não é uma coisa que a ferramenta faz; é uma
 * coisa que ela PEDE** — e quem decide se acontece é o motor.
 *
 * Em `modo = "ensaio"` nada sai daqui: a ação devolve `simulado: true` com o
 * que ela teria feito, e o passo do rastro é gravado marcado. O aluno lê o
 * rastro e liga o modo real quando estiver satisfeito.
 *
 * ⚠️ POR QUE UMA CAPACIDADE, E NÃO UMA DECLARAÇÃO NA FERRAMENTA. A primeira
 * versão do contrato desta onda pedia `age: true` no `ToolSpec`, conferido por
 * um teste que vasculha o código atrás de `fetch(` e `.insert(`. Isso é uma
 * guarda HEURÍSTICA sobre uma propriedade de SEGURANÇA: uma ferramenta que
 * chame um ajudante que por dentro faz `fetch` passa pelo grep e age em ensaio,
 * calada. É a mesma disciplina do `ctx.db` (regra 10-A): quem protege é não
 * existir outro caminho; o teste é rede.
 *
 * ⚠️ AS TRAVAS DE ENDEREÇO VALEM NOS DOIS MODOS. Em ensaio nada sai, mas a
 * recusa precisa aparecer na hora — senão o aluno liga o modo real achando que
 * o ensaio validou o endereço dele.
 *
 * ⚠️ A CONFERÊNCIA DE REDE INTERNA É FEITA SOBRE O TEXTO DO ENDEREÇO
 * (`acoes-url.ts`). Um nome de domínio que aponte pra `127.0.0.1` passa por
 * ela. `redirect: "error"` fecha o caminho do `302` pra dentro; a resolução de
 * nome antes do `fetch` fica registrada como limitação conhecida no contrato.
 *
 * ⚠️ O CORPO DA RESPOSTA NUNCA É MATERIALIZADO INTEIRO (correção da rodada 1).
 * A primeira versão desta função lia com `resposta.text()`, que decodifica o
 * corpo INTEIRO antes de qualquer corte — uma resposta de 40 MB colocava 40 MB
 * na memória antes do `TETO_DA_RESPOSTA_BYTES` entrar em ação. O processo Node
 * é COMPARTILHADO por todos os workspaces (é o mesmo processo que atende todo
 * mundo), e o container inteiro cai se ele morrer: um endereço de fora
 * devolvendo corpo gigante (ou infinito) não derrubaria só a execução de quem
 * chamou, derrubaria a plataforma pra todo mundo. Por isso `lerCorpoComTeto`
 * lê em pedaços pelo `ReadableStream`, soma BYTES (não `.length` de string,
 * que conta unidades UTF-16) e para assim que passa do teto — cancelando o
 * leitor E abortando a conexão, pra o servidor do outro lado parar de mandar
 * bytes que ninguém vai ler. Quando o `Content-Length` já anuncia um corpo
 * maior que o teto, a leitura nem começa.
 *
 * ⚠️ FALA COM O BANCO (grava o passo). Não importe de componente `"use client"`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  addDaysIso,
  loadOwnerAgendaSettings,
  loadUnifiedOwnerAgenda,
  type UnifiedCalendarEvent,
} from "@/lib/agenda/unified-calendar";
import { systemPool } from "@/lib/automation/pg";
import { executarReceitaLocal } from "@/lib/computer/executor";
import {
  type CommandLevel,
  executarComandoMac as executarComandoMacNoHost,
  gerenciarArquivoSandbox as gerenciarArquivoSandboxNoHost,
  type Level2DiagnosticKind,
} from "@/lib/computer/mac-commands";
import { ResendAdapter } from "@/lib/email/adapters/resend";
import { ResultadoDaAutomacao } from "@/lib/email/templates/resultado-da-automacao";
import { logError } from "@/lib/logger";
import { getNowPartsInTimezone } from "@/lib/personal/personal-context";
import { resolveEmailSender } from "@/lib/secrets";
import { recordSecurityAuditEvent } from "@/lib/security/audit-log";
import { assertSafePublicHttpsUrl } from "@/lib/security/ssrf-guard";
import { enviarParaCanalWhatsApp, type WhatsAppChannelPriority } from "@/lib/whatsapp/channels";
import { enviarMensagemParaContatoWhatsApp, notificarDonoWhatsApp } from "@/lib/whatsapp/send";
import type { Database } from "@/types/supabase";
import { conferirEnderecoDeSaida, PRAZO_DA_ACAO_MS, TETO_DA_RESPOSTA_BYTES } from "./acoes-url";

export type ModoDeExecucao = "ensaio" | "real";

/**
 * A frase de quando não existe remetente pra mandar email neste workspace.
 *
 * Uma constante só, usada nos DOIS lugares que podem topar com essa falta:
 * `criarAcoes` (quando o teste/chamador não injeta `enviarEmail` nenhum) e
 * `criarAcoesDoMotor` (quando `resolveEmailSender` devolve `null` de
 * verdade, pra evitar duas cópias da mesma frase divergindo com o tempo.
 *
 * ⚠️ O CAMINHO É A TELA DA PLATAFORMA, NÃO A DO WORKSPACE. Até a revisão da
 * onda 7 esta frase mandava cadastrar o Resend em "Configurações →
 * Integrações" — e aquela tela não oferece o Resend DE PROPÓSITO (email é
 * coisa do app inteiro, não de um workspace; ver o topo de
 * `app/(app)/app/[orgSlug]/settings/integracoes/page.tsx`). O cartão do Resend
 * só existe em `/plataforma/configuracoes`, que só quem cuida do sistema
 * (`platform_admins`) abre — nem o dono do workspace enxerga aquela tela.
 * Mandar pedir pra "quem administra" o workspace era mandar pedir pra quem não
 * tem como resolver.
 */
export const MENSAGEM_EMAIL_NAO_CONFIGURADO =
  "O envio de email ainda não está ligado. Peça pra quem cuida do sistema cadastrar a chave " +
  "do Resend em Plataforma → Configurações — essa tela não aparece pra quem só administra o " +
  "workspace.";

/**
 * O que uma ação devolve. Em ensaio, `simulado: true` e nada aconteceu.
 *
 * `detalhe` aparece nos DOIS ramos de sucesso e quer dizer a mesma coisa nos
 * dois: **o que a ação fez, ou o que ela teria feito**. É ele que o rastro
 * escreve no aviso "✋ Ensaio" — ver `PassoDeAcao`, logo abaixo.
 */
export type ResultadoDeAcao =
  | { ok: true; simulado: false; detalhe?: string }
  | { ok: true; simulado: true; oQueEuFaria: Record<string, unknown>; detalhe?: string }
  | { ok: false; erro: string };

export type PedidoDeEmail = { para: string[]; assunto: string; corpo: string };

export type PedidoDeHttp = {
  metodo: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  corpo?: unknown;
  cabecalhos?: Record<string, string>;
};

export type PedidoDeWhatsAppDono = {
  tipo: "handoff" | "daily_summary";
  mensagem: string;
};

export type PedidoDeMensagemWhatsAppContato = {
  destinatario: string;
  mensagem: string;
  agentId?: string;
  agentName?: string;
};

export type PedidoDeCanalWhatsApp = {
  canal: string;
  mensagem: string;
  prioridade?: WhatsAppChannelPriority;
  agentId?: string;
  agentName?: string;
};

export type PedidoDeTarefaLocal = {
  receitaSlug: string;
  parametros?: Record<string, string | number | boolean>;
  enviarParaCanal?: string;
  agentName?: string;
};

export type PedidoDeComandoMac = {
  actionKind: "diagnostic" | "terminal_zsh" | "python_inline" | "open_app" | "docker_action";
  diagnostic?: Level2DiagnosticKind;
  diagnosticArg?: string;
  command?: string;
  workingDirAlias?: "workspace" | "project";
};

export type PedidoDeArquivoSandbox = {
  action: "list" | "read" | "write";
  area?: "workspace" | "downloads" | "documents" | "project";
  relativePath?: string;
  content?: string;
};

export type PedidoDeConsultaAgendaDono = {
  dataInicio?: string;
  dataFim?: string;
  busca?: string;
  forcarAtualizacao?: boolean;
};

export function formatAgendaConsultationReport(params: {
  startDateIso: string;
  endDateIso: string;
  query?: string | null;
  events: readonly UnifiedCalendarEvent[];
  sourcesStatus: {
    atendeaiCount: number;
    icsEnabled: boolean;
    icsCount: number;
    icsWarning: string | null;
    macosEnabled: boolean;
    macosCount: number;
    macosStatus: string;
    macosWarning: string | null;
  };
}): string {
  const queryText = params.query?.trim() || "";
  const header = queryText
    ? `Busca "${queryText}" no período ${params.startDateIso} a ${params.endDateIso}:`
    : `Agenda no período ${params.startDateIso} a ${params.endDateIso}:`;

  const maxLines = 60;
  const eventLines =
    params.events.length === 0
      ? [
          queryText
            ? `Nenhum compromisso encontrado para "${queryText}" entre ${params.startDateIso} e ${params.endDateIso}.`
            : `Nenhum compromisso encontrado entre ${params.startDateIso} e ${params.endDateIso}.`,
        ]
      : params.events
          .slice(0, maxLines)
          .map(
            (ev) =>
              `${ev.dateIso} ${ev.allDay ? "Dia inteiro" : (ev.startTime ?? "--:--")} — ${ev.title} (${ev.source})${ev.protocol ? ` [${ev.protocol}]` : ""}${ev.clientName && ev.clientName !== ev.title ? ` • ${ev.clientName}` : ""}${ev.location ? ` • ${ev.location}` : ""}`,
          );

  if (params.events.length > maxLines) {
    eventLines.push(
      `... e mais ${params.events.length - maxLines} compromisso(s) (refine com data_inicio/data_fim ou busca).`,
    );
  }

  const s = params.sourcesStatus;
  const icsLine = !s.icsEnabled
    ? "Calendário externo (.ics): não configurado"
    : s.icsWarning
      ? `Calendário externo (.ics): ERRO — ${s.icsWarning}`
      : `Calendário externo (.ics): ativo (${s.icsCount} no período)`;

  const macLine = !s.macosEnabled
    ? "Calendário do Mac / iCloud: desativado"
    : s.macosWarning
      ? `Calendário do Mac / iCloud: aguardando permissão/aviso (${s.macosStatus}) — ${s.macosWarning}`
      : `Calendário do Mac / iCloud: ativo (${s.macosCount} no período)`;

  const lines = [
    header,
    ...eventLines,
    "",
    "--- Status das fontes de calendário ---",
    `- AtendeAI (agenda interna): ativa (${s.atendeaiCount} no período)`,
    `- ${icsLine}`,
    `- ${macLine}`,
  ];

  const hasSyncGap =
    (!s.icsEnabled && !s.macosEnabled) || Boolean(s.icsWarning) || Boolean(s.macosWarning);
  if (hasSyncGap) {
    lines.push(
      "⚠️ AVISO IMPORTANTE DE SINCRONIZAÇÃO: A agenda externa (Agenda iOS / iCloud / Google / Mac) NÃO está totalmente sincronizada agora. Informe isso com transparência ao dono, explique qual fonte está desativada ou sem permissão, e NUNCA afirme que a sincronização externa foi concluída com sucesso.",
    );
  }

  return lines.join("\n");
}

export type PedidoDeGestaoCompromissoDono = {
  acao: "criar" | "remarcar" | "cancelar" | "concluir";
  titulo?: string;
  protocolo?: string;
  data?: string;
  horario?: string;
  novaData?: string;
  novoHorario?: string;
  duracaoMinutos?: number;
  categoria?: string;
  observacoes?: string;
};

export type Acoes = {
  email(p: PedidoDeEmail): Promise<ResultadoDeAcao>;
  http(p: PedidoDeHttp): Promise<ResultadoDeAcao>;
  whatsappDono?(p: PedidoDeWhatsAppDono): Promise<ResultadoDeAcao>;
  mensagemWhatsAppContato?(p: PedidoDeMensagemWhatsAppContato): Promise<ResultadoDeAcao>;
  canalWhatsApp?(p: PedidoDeCanalWhatsApp): Promise<ResultadoDeAcao>;
  tarefaLocal?(p: PedidoDeTarefaLocal): Promise<ResultadoDeAcao>;
  comandoMac?(p: PedidoDeComandoMac): Promise<ResultadoDeAcao>;
  arquivoSandbox?(p: PedidoDeArquivoSandbox): Promise<ResultadoDeAcao>;
  consultarAgendaDono?(p: PedidoDeConsultaAgendaDono): Promise<ResultadoDeAcao>;
  gerenciarCompromissoDono?(p: PedidoDeGestaoCompromissoDono): Promise<ResultadoDeAcao>;
};

export type PassoDeAcao = {
  acao:
    | "email"
    | "http"
    | "whatsapp_dono"
    | "mensagem_whatsapp_contato"
    | "canal_whatsapp"
    | "tarefa_local"
    | "comando_mac"
    | "arquivo_sandbox"
    | "consultar_agenda_dono"
    | "gerenciar_compromisso_dono";
  entrada: Record<string, unknown>;
  simulado: boolean;
  erro: string | null;
  detalhe: string | null;
  duracaoMs: number;
};

type Dependencias = {
  modo: ModoDeExecucao;
  organizationId: string;
  supabase?: SupabaseClient<Database>;
  /** Grava o passo no rastro. NUNCA pode lançar. */
  registrar: (p: PassoDeAcao) => Promise<void>;
  /** Injetável pra teste. Em produção, quem monta é `criarAcoesDoMotor`. */
  enviarEmail?: (
    p: PedidoDeEmail,
  ) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  enviarWhatsAppDono?: (
    p: PedidoDeWhatsAppDono,
  ) => Promise<{ ok: true; detalhe?: string } | { ok: false; error: string }>;
  enviarMensagemWhatsAppContato?: (
    p: PedidoDeMensagemWhatsAppContato,
  ) => Promise<{ ok: true; detalhe?: string } | { ok: false; error: string }>;
  enviarCanalWhatsApp?: (
    p: PedidoDeCanalWhatsApp,
  ) => Promise<{ ok: true; detalhe?: string } | { ok: false; error: string }>;
  executarTarefaLocal?: (
    p: PedidoDeTarefaLocal,
  ) => Promise<
    | { ok: true; simulated?: boolean; oQueEuFaria?: Record<string, unknown>; detalhe: string }
    | { ok: false; error: string }
  >;
  executarComandoMac?: (
    p: PedidoDeComandoMac,
  ) => Promise<
    | { ok: true; simulated?: boolean; oQueEuFaria?: Record<string, unknown>; detalhe: string }
    | { ok: false; error: string }
  >;
  gerenciarArquivoSandbox?: (
    p: PedidoDeArquivoSandbox,
  ) => Promise<
    | { ok: true; simulated?: boolean; oQueEuFaria?: Record<string, unknown>; detalhe: string }
    | { ok: false; error: string }
  >;
  consultarAgendaDono?: (
    p: PedidoDeConsultaAgendaDono,
  ) => Promise<
    { ok: true; dados?: Record<string, unknown>; detalhe: string } | { ok: false; error: string }
  >;
  gerenciarCompromissoDono?: (p: PedidoDeGestaoCompromissoDono) => Promise<
    | {
        ok: true;
        simulated?: boolean;
        oQueEuFaria?: Record<string, unknown>;
        detalhe: string;
      }
    | { ok: false; error: string }
  >;
  /** Injetável pra teste. */
  buscar?: typeof fetch;
};

/** Quanto do que aconteceu (ou do erro) vai pro rastro. O resto é cortado. */
const TAMANHO_DETALHE_NO_RASTRO = 500;

const AVISO_DE_CORTE = "\n… (resposta cortada)";

/**
 * Quanto de um pedaço escrito pelo aluno (destinatário, assunto, endereço)
 * cabe DENTRO da frase do ensaio.
 *
 * É diferente de `TAMANHO_DETALHE_NO_RASTRO`, que corta a frase inteira lá no
 * fim: cortar aqui também é o que impede um assunto gigante de empurrar o
 * resto da frase pra fora e deixar a linha do rastro terminando no meio.
 */
const TAMANHO_DO_PEDACO_NA_FRASE = 80;

/** Junta tudo num espaço só e corta com reticências. */
function encurtar(texto: string, teto: number = TAMANHO_DO_PEDACO_NA_FRASE): string {
  const limpo = texto.replace(/\s+/g, " ").trim();
  return limpo.length <= teto ? limpo : `${limpo.slice(0, teto)}…`;
}

/**
 * O QUE EU TERIA FEITO, escrito em português, pra cada ação.
 *
 * O rastro desenha isso logo depois de "✋ Ensaio — ", então a frase começa em
 * minúscula e termina com ponto.
 */
function fraseDoEnsaioDeEmail(p: PedidoDeEmail): string {
  const destino = encurtar(p.para.join(", "));
  const assunto =
    p.assunto.trim() === "" ? ", sem assunto" : ` com o assunto "${encurtar(p.assunto)}"`;
  return `eu teria mandado um email para ${destino}${assunto}.`;
}

function fraseDoEnsaioDeHttp(p: PedidoDeHttp): string {
  return `eu teria chamado o sistema em ${encurtar(p.url, 160)} (${p.metodo}).`;
}

/**
 * O `fetch` do Node rejeita com nomes diferentes dependendo de QUEM abortou:
 * `AbortSignal.timeout()` estourando rejeita com `TimeoutError`; um
 * `AbortController.abort()` manual — inclusive o nosso, usado pra fechar a
 * conexão quando o teto de bytes estoura — rejeita com `AbortError`.
 * Confirmado rodando contra um servidor Node de verdade que nunca responde
 * (ver relatório da rodada 1). Tratamos os dois como "demorou demais": a
 * exceção do NOSSO abort por teto de bytes nunca chega aqui, porque
 * `lerCorpoComTeto` já para de ler e devolve normalmente nesse caso, sem
 * lançar.
 */
function ehErroDePrazo(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

function montarTexto(pedacos: Uint8Array[]): string {
  const tamanho = pedacos.reduce((soma, p) => soma + p.byteLength, 0);
  const bytes = new Uint8Array(tamanho);
  let offset = 0;
  for (const pedaco of pedacos) {
    bytes.set(pedaco, offset);
    offset += pedaco.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Lê o corpo da resposta em pedaços, contando BYTES, e para assim que passar
 * do teto — sem nunca materializar o corpo inteiro na memória. Ver o aviso no
 * topo do arquivo pro porquê.
 *
 * Ao estourar o teto (ou quando o `Content-Length` já anuncia um corpo maior
 * que ele), cancela o leitor E aborta `travaDeTeto` — a MESMA trava que foi
 * combinada ao sinal do `fetch` — pra fechar a conexão de verdade em vez de
 * deixar o servidor do outro lado continuar mandando bytes que ninguém vai
 * ler.
 */
async function lerCorpoComTeto(
  resposta: Response,
  tetoBytes: number,
  travaDeTeto: AbortController,
): Promise<{ texto: string; cortou: boolean }> {
  // O servidor já avisou que é maior que o teto: nem começa a ler.
  const tamanhoAnunciado = resposta.headers.get("content-length");
  if (tamanhoAnunciado !== null && Number(tamanhoAnunciado) > tetoBytes) {
    await resposta.body?.cancel().catch(() => {});
    travaDeTeto.abort();
    return { texto: "", cortou: true };
  }

  const leitor = resposta.body?.getReader();
  if (!leitor) return { texto: "", cortou: false };

  const pedacos: Uint8Array[] = [];
  let bytesLidos = 0;

  while (true) {
    const { done, value } = await leitor.read();
    if (done) break;

    if (bytesLidos + value.byteLength > tetoBytes) {
      const faltam = tetoBytes - bytesLidos;
      if (faltam > 0) pedacos.push(value.subarray(0, faltam));
      await leitor.cancel().catch(() => {});
      travaDeTeto.abort();
      return { texto: montarTexto(pedacos), cortou: true };
    }

    pedacos.push(value);
    bytesLidos += value.byteLength;
  }

  return { texto: montarTexto(pedacos), cortou: false };
}

export function criarAcoes(dep: Dependencias): Acoes {
  const ensaio = dep.modo === "ensaio";

  async function comRastro(
    acao: PassoDeAcao["acao"],
    entrada: Record<string, unknown>,
    fazer: () => Promise<ResultadoDeAcao>,
  ): Promise<ResultadoDeAcao> {
    const inicio = Date.now();
    let saida: ResultadoDeAcao;
    try {
      saida = await fazer();
    } catch (err) {
      logError("agents/acoes", err);
      saida = { ok: false, erro: "Não deu pra completar essa ação agora." };
    }

    // Vale pros DOIS ramos de sucesso: em modo real é o que aconteceu, em
    // ensaio é o que TERIA acontecido. Ver `PassoDeAcao`.
    let detalhe: string | null = null;
    if (saida.ok && saida.detalhe) {
      detalhe = saida.detalhe.slice(0, TAMANHO_DETALHE_NO_RASTRO);
    }

    // Gravar o rastro NUNCA derruba a ação: o passo é histórico, não decisão.
    try {
      await dep.registrar({
        acao,
        entrada,
        simulado: saida.ok ? saida.simulado : false,
        erro: saida.ok ? null : saida.erro,
        detalhe,
        duracaoMs: Date.now() - inicio,
      });
    } catch (err) {
      logError("agents/acoes/registrar", err);
    }
    return saida;
  }

  return {
    async email(p) {
      const entrada = { para: p.para, assunto: p.assunto };
      return comRastro("email", entrada, async () => {
        if (p.para.length === 0) {
          return { ok: false, erro: "Não dá pra mandar email sem dizer pra quem." };
        }
        if (ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: { ...entrada, corpo: p.corpo },
            detalhe: fraseDoEnsaioDeEmail(p),
          };
        }
        if (!dep.enviarEmail) {
          return { ok: false, erro: MENSAGEM_EMAIL_NAO_CONFIGURADO };
        }
        const r = await dep.enviarEmail(p);
        return r.ok ? { ok: true, simulado: false, detalhe: r.id } : { ok: false, erro: r.error };
      });
    },

    async http(p) {
      const entrada = { metodo: p.metodo, url: p.url };
      return comRastro("http", entrada, async () => {
        // As travas valem nos DOIS modos — ver o aviso no topo.
        const alvo = conferirEnderecoDeSaida(p.url);
        if (!alvo.ok) return { ok: false, erro: alvo.erro };

        if (ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: { ...entrada, corpo: p.corpo },
            detalhe: fraseDoEnsaioDeHttp(p),
          };
        }

        // DNS-level SSRF protection when using the real network fetch.
        // Offline unit tests injecting `dep.buscar` skip DNS lookup automatically.
        if (!dep.buscar) {
          const dnsCheck = await assertSafePublicHttpsUrl(p.url);
          if (!dnsCheck.ok) {
            if (dep.organizationId) {
              void recordSecurityAuditEvent({
                organizationId: dep.organizationId,
                actorType: "system",
                eventType: "security.ssrf_blocked",
                severity: "warn",
                targetRef: alvo.url.hostname,
                summary: `Bloqueio SSRF/DNS em chamada HTTP de agente (${alvo.url.hostname}).`,
                metadata: { method: p.metodo, hostname: alvo.url.hostname },
              });
            }
            return { ok: false, erro: dnsCheck.error };
          }
        }

        const buscar = dep.buscar ?? fetch;
        const relogio = AbortSignal.timeout(PRAZO_DA_ACAO_MS);
        // Trava própria: some ao sinal do prazo, e é ELA que a leitura em
        // pedaços aciona se o teto de bytes estourar — assim a conexão fecha
        // de verdade, não só o nosso laço de leitura.
        const travaDeTeto = new AbortController();

        let resposta: Response;
        let cortou: boolean;
        let texto: string;
        try {
          resposta = await buscar(alvo.url, {
            method: p.metodo,
            redirect: "error", // 302 pra dentro da rede fecha aqui
            signal: AbortSignal.any([relogio, travaDeTeto.signal]),
            headers: {
              ...(p.corpo === undefined ? {} : { "content-type": "application/json" }),
              ...p.cabecalhos,
            },
            body: p.corpo === undefined ? undefined : JSON.stringify(p.corpo),
          });
          ({ texto, cortou } = await lerCorpoComTeto(
            resposta,
            TETO_DA_RESPOSTA_BYTES,
            travaDeTeto,
          ));
        } catch (err) {
          if (ehErroDePrazo(err)) {
            return {
              ok: false,
              erro: "O sistema não respondeu a tempo. Vale tentar de novo daqui a pouco.",
            };
          }
          throw err;
        }

        const cortado = cortou ? `${texto}${AVISO_DE_CORTE}` : texto;

        if (!resposta.ok) {
          return {
            ok: false,
            erro: `O sistema respondeu com erro ${resposta.status}. Resposta: ${cortado.slice(0, TAMANHO_DETALHE_NO_RASTRO)}`,
          };
        }
        return { ok: true, simulado: false, detalhe: cortado };
      });
    },

    async whatsappDono(p) {
      const entrada = { tipo: p.tipo, mensagem: encurtar(p.mensagem, 160) };
      return comRastro("whatsapp_dono", entrada, async () => {
        if (ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: { ...entrada, mensagemCompleta: p.mensagem },
            detalhe: `eu teria avisado o WhatsApp do responsável (${p.tipo}): "${encurtar(p.mensagem, 100)}".`,
          };
        }
        if (!dep.enviarWhatsAppDono) {
          return {
            ok: false,
            erro: "Envio de WhatsApp para o responsável não está conectado nesta execução.",
          };
        }
        const r = await dep.enviarWhatsAppDono(p);
        return r.ok
          ? { ok: true, simulado: false, detalhe: r.detalhe }
          : { ok: false, erro: r.error };
      });
    },

    async mensagemWhatsAppContato(p) {
      const destinatario = p.destinatario.trim();
      const mensagem = p.mensagem.trim();
      const entrada = {
        destinatario: encurtar(destinatario, 80),
        mensagem: encurtar(mensagem, 160),
      };
      return comRastro("mensagem_whatsapp_contato", entrada, async () => {
        if (!destinatario || !mensagem) {
          return {
            ok: false,
            erro: "Informe o destinatário (nome ou número com DDD) e a mensagem para enviar.",
          };
        }
        if (/@g\.us$/i.test(destinatario) || /@broadcast$/i.test(destinatario)) {
          return {
            ok: false,
            erro: "Para enviar em grupos ou canais do WhatsApp, use a ferramenta enviar-canal-whatsapp.",
          };
        }
        if (ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: {
              ...entrada,
              destinatarioCompleto: destinatario,
              mensagemCompleta: mensagem,
            },
            detalhe: `eu teria enviado uma mensagem no WhatsApp para "${encurtar(destinatario, 60)}": "${encurtar(mensagem, 100)}".`,
          };
        }
        if (!dep.enviarMensagemWhatsAppContato) {
          return {
            ok: false,
            erro: "Envio direto de WhatsApp para contatos não está conectado nesta execução.",
          };
        }
        const r = await dep.enviarMensagemWhatsAppContato({
          ...p,
          destinatario,
          mensagem,
        });
        return r.ok
          ? { ok: true, simulado: false, detalhe: r.detalhe }
          : { ok: false, erro: r.error };
      });
    },

    async canalWhatsApp(p) {
      const entrada = {
        canal: p.canal,
        prioridade: p.prioridade ?? "info",
        mensagem: encurtar(p.mensagem, 160),
      };
      return comRastro("canal_whatsapp", entrada, async () => {
        if (!p.canal.trim() || !p.mensagem.trim()) {
          return { ok: false, erro: "Informe o canal/janela e a mensagem para enviar." };
        }
        if (ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: { ...entrada, mensagemCompleta: p.mensagem },
            detalhe: `eu teria enviado uma mensagem na janela "${p.canal}" do WhatsApp: "${encurtar(p.mensagem, 100)}".`,
          };
        }
        if (!dep.enviarCanalWhatsApp) {
          return {
            ok: false,
            erro: "Envio multi-janela no WhatsApp não está conectado nesta execução.",
          };
        }
        const r = await dep.enviarCanalWhatsApp(p);
        return r.ok
          ? { ok: true, simulado: false, detalhe: r.detalhe }
          : { ok: false, erro: r.error };
      });
    },

    async tarefaLocal(p) {
      const entrada = {
        receitaSlug: p.receitaSlug,
        enviarParaCanal: p.enviarParaCanal ?? null,
        parametros: p.parametros ?? {},
      };
      return comRastro("tarefa_local", entrada, async () => {
        if (!p.receitaSlug.trim()) {
          return { ok: false, erro: "Informe o slug da receita para executar no Mac." };
        }
        if (!dep.executarTarefaLocal) {
          if (ensaio) {
            return {
              ok: true,
              simulado: true,
              oQueEuFaria: entrada,
              detalhe: `eu teria executado a tarefa "${p.receitaSlug}" no Mac.`,
            };
          }
          return {
            ok: false,
            erro: "Executor de tarefas no computador não está conectado nesta execução.",
          };
        }
        const r = await dep.executarTarefaLocal(p);
        if (!r.ok) return { ok: false, erro: r.error };
        if (r.simulated || ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: r.oQueEuFaria ?? entrada,
            detalhe: r.detalhe,
          };
        }
        return { ok: true, simulado: false, detalhe: r.detalhe };
      });
    },

    async comandoMac(p) {
      const entrada = {
        actionKind: p.actionKind,
        diagnostic: p.diagnostic ?? null,
        diagnosticArg: p.diagnosticArg ?? null,
        command: p.command ? encurtar(p.command, 160) : null,
        workingDirAlias: p.workingDirAlias ?? "workspace",
      };
      return comRastro("comando_mac", entrada, async () => {
        if (!dep.executarComandoMac) {
          if (ensaio) {
            return {
              ok: true,
              simulado: true,
              oQueEuFaria: entrada,
              detalhe: `eu teria executado comando "${p.diagnostic ?? p.actionKind}" no Mac.`,
            };
          }
          return {
            ok: false,
            erro: "Executor de comandos no Mac não está conectado nesta execução.",
          };
        }
        const r = await dep.executarComandoMac(p);
        if (!r.ok) return { ok: false, erro: r.error };
        if (r.simulated || ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: r.oQueEuFaria ?? entrada,
            detalhe: r.detalhe,
          };
        }
        return { ok: true, simulado: false, detalhe: r.detalhe };
      });
    },

    async arquivoSandbox(p) {
      const entrada = {
        action: p.action,
        area: p.area ?? "workspace",
        relativePath: p.relativePath ?? "",
      };
      return comRastro("arquivo_sandbox", entrada, async () => {
        if (!dep.gerenciarArquivoSandbox) {
          if (ensaio) {
            return {
              ok: true,
              simulado: true,
              oQueEuFaria: entrada,
              detalhe: `eu teria executado "${p.action}" na pasta "${entrada.area}".`,
            };
          }
          return {
            ok: false,
            erro: "Gerenciador de arquivos no Mac não está conectado nesta execução.",
          };
        }
        const r = await dep.gerenciarArquivoSandbox(p);
        if (!r.ok) return { ok: false, erro: r.error };
        if (r.simulated || ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: r.oQueEuFaria ?? entrada,
            detalhe: r.detalhe,
          };
        }
        return { ok: true, simulado: false, detalhe: r.detalhe };
      });
    },

    async consultarAgendaDono(p) {
      const entrada = {
        dataInicio: p.dataInicio ?? null,
        dataFim: p.dataFim ?? null,
        busca: p.busca ?? null,
        forcarAtualizacao: Boolean(p.forcarAtualizacao),
      };
      return comRastro("consultar_agenda_dono", entrada, async () => {
        if (!dep.consultarAgendaDono) {
          return {
            ok: false,
            erro: "Consulta à agenda pessoal do dono não está conectada nesta execução.",
          };
        }
        const r = await dep.consultarAgendaDono(p);
        if (!r.ok) return { ok: false, erro: r.error };
        return {
          ok: true,
          simulado: false,
          detalhe: r.detalhe,
        };
      });
    },

    async gerenciarCompromissoDono(p) {
      const entrada = {
        acao: p.acao,
        titulo: p.titulo ?? null,
        protocolo: p.protocolo ?? null,
        data: p.data ?? null,
        horario: p.horario ?? null,
        novaData: p.novaData ?? null,
        novoHorario: p.novoHorario ?? null,
      };
      return comRastro("gerenciar_compromisso_dono", entrada, async () => {
        if (ensaio) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: { ...entrada, observacoes: p.observacoes ?? null },
            detalhe: `eu teria executado "${p.acao}" na agenda do dono.`,
          };
        }
        if (!dep.gerenciarCompromissoDono) {
          return {
            ok: false,
            erro: "Gerenciamento da agenda pessoal do dono não está conectado nesta execução.",
          };
        }
        const r = await dep.gerenciarCompromissoDono(p);
        if (!r.ok) return { ok: false, erro: r.error };
        if (r.simulated) {
          return {
            ok: true,
            simulado: true,
            oQueEuFaria: r.oQueEuFaria ?? entrada,
            detalhe: r.detalhe,
          };
        }
        return {
          ok: true,
          simulado: false,
          detalhe: r.detalhe,
        };
      });
    },
  };
}

/**
 * O `ctx.acao` de VERDADE — o que o motor monta em toda execução (onda 7,
 * task 4). `criarAcoes` (acima) é o mecanismo genérico e testável sem rede;
 * esta função é o único ponto que resolve dependências reais: o remetente de
 * email do workspace e o `fetch` do runtime (por injeção padrão em `criarAcoes`).
 *
 * ⚠️ `resolveEmailSender`, NÃO `getEmailProvider` (correção da rodada 2).
 * `getEmailProvider` (`lib/email/index.ts`) devolve um `ConsoleAdapter` de
 * FALLBACK quando não existe chave cadastrada — e esse adapter responde
 * `{ ok: true, id: "console-..." }` sem mandar nada de verdade. Isso é CERTO
 * pro caminho de convite (onde só quem administra vê o registro do servidor
 * e sabe copiar o link), mas seria uma MENTIRA aqui: o rastro gravaria
 * `simulado: false` com um id de sucesso, o modelo leria isso como "mandei o
 * email" e diria isso pro aluno — mesmo em modo REAL, sem chave nenhuma
 * cadastrada. `resolveEmailSender` devolve `null` quando não há chave, e é
 * ESSE `null` que vira o erro explícito abaixo, em vez de um sucesso forjado.
 *
 * ⚠️ RESOLVIDO SOB DEMANDA, dentro de `enviarEmail`, na primeira vez que a
 * ferramenta manda um email. Resolver adiantado custaria uma ida ao cofre em
 * TODA execução de TODO agente, e a imensa maioria delas não manda email
 * nenhum.
 *
 * ⚠️ `organizationId` e `supabase` são usados aqui (é com eles que
 * `resolveEmailSender` acha a chave certa — workspace → plataforma →
 * variável de ambiente). NÃO recebe `runId`: quem grava o passo no rastro é
 * o `registrar` que o motor injeta, e o `recorder` já fecha sobre o `runId`
 * dele mesmo (`recorder.recordAcaoStep`) — `criarAcoes` nunca precisou desse
 * dado.
 */
export function criarAcoesDoMotor(p: {
  modo: ModoDeExecucao;
  organizationId: string;
  supabase: SupabaseClient<Database>;
  registrar: (passo: PassoDeAcao) => Promise<void>;
  agentId?: string;
  allowLocalComputerTasks?: boolean;
  localCommandLevel?: CommandLevel;
  localChannelId?: string | null;
  localTriggerSource?: "panel" | "cron" | "owner_whatsapp" | "agent_tool";
}): Acoes {
  return criarAcoes({
    ...p,
    enviarEmail: async (pedido) => {
      const remetente = await resolveEmailSender({
        organizationId: p.organizationId,
        supabase: p.supabase,
      });
      if (!remetente) return { ok: false, error: MENSAGEM_EMAIL_NAO_CONFIGURADO };

      const provedor = new ResendAdapter(remetente.apiKey, remetente.from);
      // Um email por destinatário: o adaptador (`EmailProvider.send`) aceita
      // só um `to`, e mandar todo mundo em cópia (`cc`) exporia o endereço de
      // um cliente pro outro — o mesmo cuidado de `lib/invitations`.
      const resultados = await Promise.all(
        pedido.para.map((to) =>
          provedor.send({
            to,
            subject: pedido.assunto,
            react: ResultadoDaAutomacao({ corpo: pedido.corpo }),
          }),
        ),
      );
      const falhou = resultados.find((r) => !r.ok);
      if (falhou && !falhou.ok) return { ok: false, error: falhou.error };
      // `pedido.para` já foi conferido como não-vazio por `criarAcoes` antes
      // de chegar aqui, então `resultados[0]` sempre existe — mas o tipo do
      // array não sabe disso, daí a checagem `primeiro?.ok` de sobra.
      const primeiro = resultados[0];
      return { ok: true, id: primeiro?.ok ? primeiro.id : "" };
    },
    enviarWhatsAppDono: async (pedido) => {
      const r = await notificarDonoWhatsApp({
        organizationId: p.organizationId,
        text: pedido.mensagem,
        kind: pedido.tipo,
      });
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, detalhe: r.skipped ?? "WhatsApp do responsável notificado." };
    },
    enviarMensagemWhatsAppContato: async (pedido) => {
      if (p.allowLocalComputerTasks !== true) {
        return {
          ok: false,
          error:
            "Bloqueado por segurança: apenas o dono do WhatsApp (em conversa própria, grupo autorizado ou painel autenticado) pode enviar mensagens para outros contatos.",
        };
      }
      const r = await enviarMensagemParaContatoWhatsApp({
        organizationId: p.organizationId,
        destinatario: pedido.destinatario,
        mensagem: pedido.mensagem,
        agentId: pedido.agentId ?? p.agentId,
        agentName: pedido.agentName,
      });
      if (!r.ok) return { ok: false, error: r.error };
      return {
        ok: true,
        detalhe: `Mensagem enviada no WhatsApp para ${r.contactName} (${r.targetTo}).`,
      };
    },
    enviarCanalWhatsApp: async (pedido) => {
      const r = await enviarParaCanalWhatsApp({
        organizationId: p.organizationId,
        channelRef: pedido.canal,
        message: pedido.mensagem,
        priority: pedido.prioridade,
        agentId: pedido.agentId ?? p.agentId,
        agentName: pedido.agentName,
      });
      if (!r.ok) return { ok: false, error: r.error };
      return {
        ok: true,
        detalhe: `Enviado na janela "${r.channelName}" (${r.channelCode}).`,
      };
    },
    executarTarefaLocal: async (pedido) => {
      const r = await executarReceitaLocal({
        organizationId: p.organizationId,
        recipeSlug: pedido.receitaSlug,
        params: pedido.parametros,
        triggeredBy: p.localTriggerSource ?? "agent_tool",
        agentId: p.agentId ?? null,
        agentName: pedido.agentName ?? null,
        allowLocalComputerTasks: p.allowLocalComputerTasks === true,
        mode: p.modo,
        notifyChannelOverride: pedido.enviarParaCanal ?? null,
      });
      if (!r.ok) return { ok: false, error: r.error };
      if (r.simulated) {
        return {
          ok: true,
          simulated: true,
          oQueEuFaria: r.oQueEuFaria,
          detalhe: r.summary,
        };
      }
      return {
        ok: true,
        simulated: false,
        detalhe: r.stdout || `Receita "${r.recipeName}" executada com sucesso.`,
      };
    },
    executarComandoMac: async (pedido) => {
      const level: CommandLevel =
        p.localCommandLevel ?? (p.allowLocalComputerTasks === true ? 2 : 1);
      const r = await executarComandoMacNoHost({
        organizationId: p.organizationId,
        channelId: p.localChannelId ?? null,
        agentId: p.agentId ?? null,
        commandLevel: level,
        mode: p.modo,
        allowLocalComputerTasks: p.allowLocalComputerTasks === true,
        actionKind: pedido.actionKind,
        diagnostic: pedido.diagnostic,
        diagnosticArg: pedido.diagnosticArg,
        command: pedido.command,
        workingDirAlias: pedido.workingDirAlias,
      });
      if (!r.ok) return { ok: false, error: r.error };
      if (r.simulated) {
        return {
          ok: true,
          simulated: true,
          oQueEuFaria: r.oQueEuFaria,
          detalhe: r.summary,
        };
      }
      if (r.requiresApproval) {
        return {
          ok: true,
          simulated: false,
          detalhe: r.promptForUser,
        };
      }
      return {
        ok: true,
        simulated: false,
        detalhe: r.output,
      };
    },
    gerenciarArquivoSandbox: async (pedido) => {
      const level: CommandLevel =
        p.localCommandLevel ?? (p.allowLocalComputerTasks === true ? 2 : 1);
      const r = await gerenciarArquivoSandboxNoHost({
        mode: p.modo,
        action: pedido.action,
        area: pedido.area,
        relativePath: pedido.relativePath,
        content: pedido.content,
        allowLocalComputerTasks: p.allowLocalComputerTasks === true,
        commandLevel: level,
      });
      if (!r.ok) return { ok: false, error: r.error };
      if (r.simulated) {
        return {
          ok: true,
          simulated: true,
          oQueEuFaria: r.oQueEuFaria,
          detalhe: r.summary,
        };
      }
      return {
        ok: true,
        simulated: false,
        detalhe: r.output,
      };
    },
    consultarAgendaDono: async (pedido) => {
      if (p.allowLocalComputerTasks !== true) {
        return {
          ok: false,
          error:
            "Bloqueado por segurança: apenas o dono do workspace (conversa própria, grupo autorizado ou painel autenticado) pode consultar detalhes privados da agenda.",
        };
      }
      const pool = systemPool();
      const settings = await loadOwnerAgendaSettings(pool, p.organizationId);
      const nowInfo = getNowPartsInTimezone(new Date(), settings.timezone);
      const currentYear = Number(nowInfo.dateIso.slice(0, 4));
      const hasQuery = Boolean(pedido.busca?.trim());

      let startDateIso = pedido.dataInicio;
      let endDateIso = pedido.dataFim;
      if (!startDateIso && !endDateIso) {
        if (hasQuery) {
          startDateIso = `${currentYear}-01-01`;
          endDateIso = `${currentYear + 1}-12-31`;
        } else {
          startDateIso = nowInfo.dateIso;
          endDateIso = addDaysIso(nowInfo.dateIso, 30);
        }
      } else if (startDateIso && !endDateIso) {
        endDateIso = addDaysIso(startDateIso, 30);
      } else if (!startDateIso && endDateIso) {
        startDateIso = nowInfo.dateIso <= endDateIso ? nowInfo.dateIso : `${currentYear}-01-01`;
      }

      const loaded = await loadUnifiedOwnerAgenda({
        pool,
        organizationId: p.organizationId,
        startDateIso,
        endDateIso,
        query: pedido.busca,
        bypassCache: Boolean(pedido.forcarAtualizacao),
      });

      const detalhe = formatAgendaConsultationReport({
        startDateIso: loaded.startDateIso,
        endDateIso: loaded.endDateIso,
        query: pedido.busca,
        events: loaded.events,
        sourcesStatus: loaded.sourcesStatus,
      });

      return {
        ok: true,
        detalhe,
        dados: {
          periodo: { inicio: loaded.startDateIso, fim: loaded.endDateIso },
          busca: pedido.busca?.trim() || null,
          total: loaded.events.length,
          fontes: loaded.sourcesStatus,
          compromissos: loaded.events.map((ev) => ({
            origem: ev.source,
            data: ev.dateIso,
            inicio: ev.allDay ? "dia_inteiro" : ev.startTime,
            fim: ev.endTime,
            titulo: ev.title,
            cliente: ev.clientName ?? null,
            local: ev.location ?? null,
            protocolo: ev.protocol ?? null,
            categoria: ev.category ?? null,
          })),
        },
      };
    },
    gerenciarCompromissoDono: async (pedido) => {
      if (p.allowLocalComputerTasks !== true) {
        return {
          ok: false,
          error:
            "Bloqueado por segurança: apenas o dono do workspace pode criar, remarcar ou cancelar compromissos da própria agenda.",
        };
      }
      const pool = systemPool();

      if (pedido.acao === "criar") {
        const titulo = pedido.titulo?.trim();
        if (!titulo || !pedido.data || !pedido.horario) {
          return {
            ok: false,
            error: "Para criar compromisso informe título, data (AAAA-MM-DD) e horário (HH:MM).",
          };
        }
        const protocol = `AG-${Date.now().toString(36).toUpperCase()}`;
        const ownerRes = await pool.query<{ owner_display_name: string | null }>(
          `SELECT owner_display_name FROM public.owner_personal_settings WHERE organization_id = $1 LIMIT 1`,
          [p.organizationId],
        );
        const ownerName = ownerRes.rows[0]?.owner_display_name?.trim() || "Responsável";
        const conflictRes = await pool.query<{
          id: string;
          service_name: string;
          protocol: string;
        }>(
          `SELECT id, service_name, protocol
           FROM public.appointments
           WHERE organization_id = $1
             AND scheduled_date = $2::date
             AND status IN ('confirmed', 'pending')
             AND left(scheduled_time::text, 5) = $3
           LIMIT 1`,
          [p.organizationId, pedido.data, pedido.horario],
        );
        if (conflictRes.rows[0]) {
          return {
            ok: false,
            error: `Já existe um compromisso neste horário (${pedido.data} às ${pedido.horario}): ${conflictRes.rows[0].service_name} (${conflictRes.rows[0].protocol}).`,
          };
        }
        await pool.query(
          `INSERT INTO public.appointments (
             organization_id, protocol, agent_id, category, client_name, client_phone,
             service_name, scheduled_date, scheduled_time, duration_minutes, status, notes
           ) VALUES ($1, $2, $3, $4, $5, 'agenda-dono', $6, $7::date, $8::time, $9, 'confirmed', $10)`,
          [
            p.organizationId,
            protocol,
            p.agentId ?? null,
            pedido.categoria || "pessoal",
            ownerName,
            titulo,
            pedido.data,
            `${pedido.horario}:00`,
            pedido.duracaoMinutos ?? 60,
            pedido.observacoes?.trim() || null,
          ],
        );
        return {
          ok: true,
          detalhe: `Compromisso "${titulo}" criado para ${pedido.data} às ${pedido.horario} (protocolo ${protocol}). Os lembretes automáticos serão enviados nos horários configurados.`,
          dados: { protocol, titulo, data: pedido.data, horario: pedido.horario },
        };
      }

      // Locate existing appointment for remarcar/cancelar/concluir
      type TargetAppointmentRow = {
        id: string;
        protocol: string;
        service_name: string;
        scheduled_date: string;
        scheduled_time: string;
      };
      const nowInfo = getNowPartsInTimezone(new Date(), "America/Sao_Paulo");
      let targetRow: TargetAppointmentRow | null = null;

      if (pedido.protocolo?.trim()) {
        const byProto = await pool.query<TargetAppointmentRow>(
          `SELECT id, protocol, service_name, scheduled_date::text AS scheduled_date, left(scheduled_time::text, 5) AS scheduled_time
           FROM public.appointments
           WHERE organization_id = $1 AND UPPER(protocol) = UPPER($2)
           LIMIT 1`,
          [p.organizationId, pedido.protocolo.trim()],
        );
        targetRow = byProto.rows[0] ?? null;
      } else {
        const listRes = await pool.query<TargetAppointmentRow>(
          `SELECT id, protocol, service_name, scheduled_date::text AS scheduled_date, left(scheduled_time::text, 5) AS scheduled_time
           FROM public.appointments
           WHERE organization_id = $1
             AND status IN ('confirmed', 'pending')
             AND scheduled_date >= $2::date
           ORDER BY scheduled_date ASC, scheduled_time ASC
           LIMIT 40`,
          [p.organizationId, pedido.data || nowInfo.dateIso],
        );
        const rows = listRes.rows;
        const titleNorm = (pedido.titulo || "").toLowerCase().trim();
        targetRow =
          rows.find(
            (r) =>
              (!pedido.data || r.scheduled_date === pedido.data) &&
              (!pedido.horario || r.scheduled_time === pedido.horario) &&
              (!titleNorm || r.service_name.toLowerCase().includes(titleNorm)),
          ) ?? null;
      }

      if (!targetRow) {
        return {
          ok: false,
          error:
            "Não encontrei esse compromisso na agenda interna. Informe o protocolo (AG-...) ou a data/horário/título exato.",
        };
      }

      if (pedido.acao === "cancelar") {
        await pool.query(
          `UPDATE public.appointments SET status = 'cancelled', updated_at = now() WHERE id = $1 AND organization_id = $2`,
          [targetRow.id, p.organizationId],
        );
        await pool.query(
          `DELETE FROM public.owner_agenda_notifications WHERE organization_id = $1 AND event_key LIKE $2`,
          [p.organizationId, `apt:${targetRow.id}:%`],
        );
        return {
          ok: true,
          detalhe: `Compromisso "${targetRow.service_name}" (${targetRow.protocol}) de ${targetRow.scheduled_date} às ${targetRow.scheduled_time} cancelado.`,
        };
      }

      if (pedido.acao === "concluir") {
        await pool.query(
          `UPDATE public.appointments SET status = 'completed', updated_at = now() WHERE id = $1 AND organization_id = $2`,
          [targetRow.id, p.organizationId],
        );
        return {
          ok: true,
          detalhe: `Compromisso "${targetRow.service_name}" (${targetRow.protocol}) marcado como concluído.`,
        };
      }

      // remarcar
      const nextDate = pedido.novaData || targetRow.scheduled_date;
      const nextTime = pedido.novoHorario || targetRow.scheduled_time;
      if (nextDate === targetRow.scheduled_date && nextTime === targetRow.scheduled_time) {
        return {
          ok: false,
          error: "Informe `nova_data` e/ou `novo_horario` diferentes do agendamento atual.",
        };
      }

      const conflictRes = await pool.query<{ id: string; service_name: string }>(
        `SELECT id, service_name
         FROM public.appointments
         WHERE organization_id = $1
           AND id <> $2
           AND scheduled_date = $3::date
           AND status IN ('confirmed', 'pending')
           AND left(scheduled_time::text, 5) = $4
         LIMIT 1`,
        [p.organizationId, targetRow.id, nextDate, nextTime],
      );
      if (conflictRes.rows[0]) {
        return {
          ok: false,
          error: `Já existe outro compromisso em ${nextDate} às ${nextTime} (${conflictRes.rows[0].service_name}).`,
        };
      }

      await pool.query(
        `UPDATE public.appointments
         SET scheduled_date = $1::date,
             scheduled_time = $2::time,
             reminder_24h_sent_at = NULL,
             reminder_2h_sent_at = NULL,
             updated_at = now()
         WHERE id = $3 AND organization_id = $4`,
        [nextDate, `${nextTime}:00`, targetRow.id, p.organizationId],
      );
      await pool.query(
        `DELETE FROM public.owner_agenda_notifications WHERE organization_id = $1 AND event_key LIKE $2`,
        [p.organizationId, `apt:${targetRow.id}:%`],
      );

      // Keep unused import guard happy while ensuring valid date helper availability
      void addDaysIso;
      return {
        ok: true,
        detalhe: `Compromisso "${targetRow.service_name}" (${targetRow.protocol}) remarcado de ${targetRow.scheduled_date} ${targetRow.scheduled_time} para ${nextDate} às ${nextTime}. Lembretes rearmados.`,
        dados: { protocol: targetRow.protocol, data: nextDate, horario: nextTime },
      };
    },
  });
}
