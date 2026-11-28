import { z } from "zod";

export type AgentPresetId =
  | "secretaria"
  | "vendas"
  | "suporte"
  | "financeiro"
  | "personalizado";

export type AgentPreset = {
  id: AgentPresetId;
  label: string;
  badge: string;
  description: string;
  defaultName: string;
  defaultTools: string[];
  systemPrompt: string;
};

export const AGENT_PRESETS: readonly AgentPreset[] = [
  {
    id: "secretaria",
    label: "Recepcionista / Secretária",
    badge: "Atendimento",
    description: "Recepciona clientes no WhatsApp, consulta horários, agenda compromissos e transfere para especialistas.",
    defaultName: "Secretária Virtual",
    defaultTools: [
      "buscar-na-base",
      "consultar-disponibilidade",
      "reservar-horario",
      "calcular-orcamento",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é a secretária e recepcionista virtual da empresa.",
      "Receba cada cliente com educação, tire dúvidas consultando a base (`buscar-na-base`) e os serviços (`calcular-orcamento`).",
      "Quando o cliente quiser marcar horário, verifique com `consultar-disponibilidade` e confirme com `reservar-horario`.",
      "Sempre registre dados importantes do cliente com `salvar-registro` e, se houver outro especialista melhor para o assunto em `equipe_agentes_disponiveis`, use `transferir-agente`.",
    ].join("\n"),
  },
  {
    id: "vendas",
    label: "Comercial / Vendas",
    badge: "Vendas",
    description: "Qualifica leads, envia orçamentos, agenda reuniões comerciais e registra propostas na central.",
    defaultName: "Consultor Comercial",
    defaultTools: [
      "buscar-na-base",
      "calcular-orcamento",
      "consultar-disponibilidade",
      "reservar-horario",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é o especialista comercial e de vendas da empresa.",
      "Qualifique o interesse do cliente com perguntas curtas, apresente valores oficiais com `calcular-orcamento` e tire dúvidas com `buscar-na-base`.",
      "Sempre salve cada lead qualificado e orçamento enviado usando `salvar-registro` (tipo 'lead' ou 'orcamento') com os detalhes do pedido no campo `dados`.",
      "Quando o cliente quiser conversar em uma chamada ou visita, agende uma reunião com `reservar-horario` (categoria 'reuniao').",
    ].join("\n"),
  },
  {
    id: "suporte",
    label: "Suporte Técnico",
    badge: "Suporte",
    description: "Resolve dúvidas técnicas pela base de conhecimento, abre chamados/tickets e agenda atendimentos.",
    defaultName: "Analista de Suporte",
    defaultTools: [
      "buscar-na-base",
      "salvar-registro",
      "consultar-registros",
      "consultar-disponibilidade",
      "reservar-horario",
      "transferir-agente",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é o especialista de suporte técnico da empresa.",
      "Consulte sempre `consultar-registros` pelo telefone do cliente para ver chamados anteriores e `buscar-na-base` para instruções técnicas.",
      "Ao receber um problema ou solicitação, registre um chamado estruturado com `salvar-registro` (tipo 'ticket') incluindo aparelho/serviço, sintoma e prioridade em `dados`.",
      "Se precisar agendar suporte presencial ou remoto, use `reservar-horario` (categoria 'suporte').",
    ].join("\n"),
  },
  {
    id: "financeiro",
    label: "Financeiro & Cobrança",
    badge: "Financeiro",
    description: "Organiza boletos/Pix, negociações, comprovantes e registra compromissos de pagamento.",
    defaultName: "Assistente Financeiro",
    defaultTools: [
      "buscar-na-base",
      "salvar-registro",
      "consultar-registros",
      "reservar-horario",
      "transferir-agente",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é o assistente financeiro da empresa.",
      "Atenda de forma educada e organizada questões sobre pagamentos, faturas, recibos e negociações.",
      "Consulte `consultar-registros` para checar pendências do contato e grave combinados ou comprovantes com `salvar-registro` (tipo 'cobranca').",
      "Se o cliente desejar negociar com um humano, acione `solicitar-humano`.",
    ].join("\n"),
  },
  {
    id: "personalizado",
    label: "Agente Personalizado",
    badge: "Livre",
    description: "Comece do zero definindo instruções, área de atuação, agenda e registros sob medida.",
    defaultName: "Novo Especialista",
    defaultTools: [
      "buscar-na-base",
      "consultar-disponibilidade",
      "reservar-horario",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é um assistente especialista deste workspace.",
      "Responda em português claro, objetivo e cordial.",
      "Use `buscar-na-base` para consultar documentos da empresa, `salvar-registro` / `consultar-registros` para armazenar e recuperar fichas/dados na central, e `reservar-horario` sempre que precisar registrar um compromisso com data e hora.",
    ].join("\n"),
  },
];

export const criarAgenteSchema = z.object({
  orgSlug: z.string().min(1),
  presetId: z.enum(["secretaria", "vendas", "suporte", "financeiro", "personalizado"]).default("personalizado"),
  name: z.string().trim().min(2, "Dê um nome ao agente (mínimo 2 letras).").max(80),
  description: z.string().trim().max(240).optional(),
  systemPrompt: z.string().trim().min(10, "Escreva as instruções do agente (mínimo 10 caracteres).").max(8000),
  tools: z.array(z.string()).default([]),
});

export const atualizarAgenteConfigSchema = z.object({
  orgSlug: z.string().min(1),
  agentId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).optional(),
  systemPrompt: z.string().trim().min(10).max(8000),
  tools: z.array(z.string()),
});

export const alternarStatusAgenteSchema = z.object({
  orgSlug: z.string().min(1),
  agentId: z.string().uuid(),
  active: z.boolean(),
});

export const excluirAgenteSchema = z.object({
  orgSlug: z.string().min(1),
  agentId: z.string().uuid(),
});
