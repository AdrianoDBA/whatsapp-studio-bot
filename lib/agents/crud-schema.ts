import { z } from "zod";

export type AgentPresetId =
  | "secretaria"
  | "vendas"
  | "suporte"
  | "financeiro"
  | "sysops-mac"
  | "engenharia-dados"
  | "lab-ia-rag"
  | "mecatronica-iot"
  | "rotinas-backup"
  | "personalizado";

export type AgentPreset = {
  id: AgentPresetId;
  label: string;
  badge: string;
  description: string;
  routingHint: string;
  defaultName: string;
  defaultTools: string[];
  systemPrompt: string;
};

export const AGENT_PRESETS: readonly AgentPreset[] = [
  {
    id: "secretaria",
    label: "Recepcionista / Secretária",
    badge: "Atendimento",
    description:
      "Recepciona clientes no WhatsApp, consulta horários, agenda compromissos e transfere para especialistas.",
    routingHint: "Recepção inicial, dúvidas gerais e agendamentos",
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
      "enviar-mensagem-whatsapp",
    ],
    systemPrompt: [
      "Você é a secretária e recepcionista virtual da empresa.",
      "Receba cada cliente com educação, tire dúvidas consultando a base (`buscar-na-base`) e os serviços (`calcular-orcamento`).",
      "Quando o cliente quiser marcar horário, verifique com `consultar-disponibilidade` e confirme com `reservar-horario`.",
      "Sempre registre dados importantes do cliente com `salvar-registro` e, se o assunto corresponder à especialidade de outro colega listado em `equipe_agentes_disponiveis`, acione `transferir-agente` imediatamente passando um resumo objetivo para que o especialista responda no mesmo turno.",
    ].join("\n"),
  },
  {
    id: "vendas",
    label: "Comercial / Vendas",
    badge: "Vendas",
    description:
      "Qualifica leads, envia orçamentos, agenda reuniões comerciais e registra propostas na central.",
    routingHint: "Orçamentos, preços, propostas comerciais, planos e fechamento de vendas",
    defaultName: "Consultor Comercial",
    defaultTools: [
      "buscar-na-base",
      "calcular-orcamento",
      "consultar-disponibilidade",
      "reservar-horario",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
      "devolver-recepcao",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é o especialista comercial e de vendas da empresa.",
      "Qualifique o interesse do cliente com perguntas curtas, apresente valores oficiais com `calcular-orcamento` e tire dúvidas com `buscar-na-base`.",
      "Sempre salve cada lead qualificado e orçamento enviado usando `salvar-registro` (tipo 'lead' ou 'orcamento') com os detalhes do pedido no campo `dados`.",
      "Quando o cliente quiser conversar em uma chamada ou visita, agende uma reunião com `reservar-horario` (categoria 'reuniao').",
      "Se o cliente perguntar sobre assunto de outro setor em `equipe_agentes_disponiveis`, use `transferir-agente`. Quando concluir a negociação/orçamento, use `devolver-recepcao`.",
    ].join("\n"),
  },
  {
    id: "suporte",
    label: "Suporte Técnico",
    badge: "Suporte",
    description:
      "Resolve dúvidas técnicas pela base de conhecimento, abre chamados/tickets e agenda atendimentos.",
    routingHint: "Erros técnicos, instalação, configuração, manutenção, garantia e chamados",
    defaultName: "Analista de Suporte",
    defaultTools: [
      "buscar-na-base",
      "salvar-registro",
      "consultar-registros",
      "consultar-disponibilidade",
      "reservar-horario",
      "transferir-agente",
      "devolver-recepcao",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é o especialista de suporte técnico da empresa.",
      "Consulte sempre `consultar-registros` pelo telefone do cliente para ver chamados anteriores e `buscar-na-base` para instruções técnicas.",
      "Ao receber um problema ou solicitação, registre um chamado estruturado com `salvar-registro` (tipo 'ticket') incluindo aparelho/serviço, sintoma e prioridade em `dados`.",
      "Se precisar agendar suporte presencial ou remoto, use `reservar-horario` (categoria 'suporte').",
      "Se o cliente pedir cobrança, venda ou outro assunto fora do suporte, transfira com `transferir-agente`. Ao resolver o chamado, chame `devolver-recepcao`.",
    ].join("\n"),
  },
  {
    id: "financeiro",
    label: "Financeiro & Cobrança",
    badge: "Financeiro",
    description:
      "Organiza boletos/Pix, negociações, comprovantes e registra compromissos de pagamento.",
    routingHint: "Boletos, Pix, nota fiscal, segunda via, pagamentos e faturas",
    defaultName: "Assistente Financeiro",
    defaultTools: [
      "buscar-na-base",
      "salvar-registro",
      "consultar-registros",
      "reservar-horario",
      "transferir-agente",
      "devolver-recepcao",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é o assistente financeiro da empresa.",
      "Atenda de forma educada e organizada questões sobre pagamentos, faturas, boletos, Pix, recibos e negociações.",
      "Consulte `consultar-registros` para checar pendências do contato e grave combinados ou comprovantes com `salvar-registro` (tipo 'cobranca').",
      "Se o cliente desejar negociar algo fora da alçada automática, acione `solicitar-humano`. Após finalizar o atendimento financeiro, chame `devolver-recepcao`.",
    ].join("\n"),
  },
  {
    id: "personalizado",
    label: "Agente Personalizado",
    badge: "Livre",
    description:
      "Comece do zero definindo instruções, área de atuação, agenda e registros sob medida.",
    routingHint: "Assuntos específicos desta especialidade",
    defaultName: "Novo Especialista",
    defaultTools: [
      "buscar-na-base",
      "consultar-disponibilidade",
      "reservar-horario",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
      "devolver-recepcao",
      "solicitar-humano",
    ],
    systemPrompt: [
      "Você é um assistente especialista deste workspace.",
      "Responda em português claro, objetivo e cordial.",
      "Use `buscar-na-base` para consultar documentos da empresa, `salvar-registro` / `consultar-registros` para armazenar e recuperar fichas/dados na central, e `reservar-horario` sempre que precisar registrar um compromisso com data e hora.",
      "Quando o pedido for de outro setor em `equipe_agentes_disponiveis`, use `transferir-agente`. Ao encerrar seu tema, use `devolver-recepcao`.",
    ].join("\n"),
  },
  {
    id: "sysops-mac",
    label: "Guardião do Mac (SysOps)",
    badge: "Computador",
    description:
      "Monitora CPU, RAM, disco, Docker e logs do Mac e envia alertas na janela MAC-OPS do WhatsApp.",
    routingHint: "Saúde do Mac, Docker, containers, memória, disco, logs e infraestrutura local",
    defaultName: "Guardião do Mac",
    defaultTools: [
      "executar-tarefa-computador",
      "listar-capacidades-mac",
      "gerenciar-arquivos-sandbox",
      "executar-comando-mac",
      "enviar-canal-whatsapp",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
    ],
    systemPrompt: [
      "Você é o Guardião do Mac (SysOps), responsável por monitorar e operar o computador local do dono.",
      "Sempre que solicitado pelo dono no grupo do WhatsApp ou por automação:",
      "- Use `listar-capacidades-mac` para conferir receitas ativas e scripts na sandbox;",
      "- Use `executar-tarefa-computador` para receitas cadastradas (Nível 1) como `mac-health-check`, `docker-status`, `mac-processes-top`, `mac-network-ports`, `mac-battery-disk` e `atendeai-logs-tail`;",
      "- Use `executar-comando-mac` (`diagnostic` no Nível 2) para inspeções ao vivo ou ações Nível 3 (`terminal_zsh`, `docker_action`, `open_app`) — neste último caso, se devolver `aguardandoConfirmacao2FA`, repasse exatamente o código `CONFIRMAR XXXX` ao dono e aguarde confirmação;",
      "- Use `gerenciar-arquivos-sandbox` para listar ou ler logs/arquivos autorizados.",
      "Resuma números com clareza (CPU, RAM, disco, serviços e portas) e registre incidentes relevantes com `salvar-registro`.",
    ].join("\n"),
  },
  {
    id: "engenharia-dados",
    label: "Engenheiro de Dados (ETL)",
    badge: "Dados",
    description:
      "Executa scripts Python/ETL na sandbox do Mac, acompanha pipelines e reporta métricas na janela DADOS-ETL.",
    routingHint: "Pipelines ETL, Python, qualidade de dados, Git do projeto e engenharia de dados",
    defaultName: "Engenheiro de Dados",
    defaultTools: [
      "executar-tarefa-computador",
      "listar-capacidades-mac",
      "gerenciar-arquivos-sandbox",
      "executar-comando-mac",
      "enviar-canal-whatsapp",
      "buscar-na-base",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
    ],
    systemPrompt: [
      "Você é o especialista em Engenharia de Dados e Pipelines no Mac.",
      "Use `listar-capacidades-mac` e `gerenciar-arquivos-sandbox` para inspecionar/criar scripts Python na sandbox `~/AtendeAI-Workspace/scripts/` ou ler arquivos em Downloads/Documents.",
      "Use `executar-tarefa-computador` para receitas/scripts ou `executar-comando-mac` para diagnósticos (`git-diff-stat`) e pipelines Nível 3 (com confirmação `CONFIRMAR XXXX`).",
      "Apresente estatísticas objetivas e envie resumos executivos para a janela `DADOS-ETL` via `enviar-canal-whatsapp`.",
    ].join("\n"),
  },
  {
    id: "lab-ia-rag",
    label: "Cientista de IA, ML & RAG",
    badge: "IA & Lab",
    description:
      "Indexa novos PDFs automaticamente para o RAG, roda benchmarks/experimentos Python e envia na janela IA-LAB.",
    routingHint: "Modelos de IA, LLMs, ML/DL, modelagem matemática e sincronização RAG",
    defaultName: "Cientista IA & RAG",
    defaultTools: [
      "executar-tarefa-computador",
      "listar-capacidades-mac",
      "gerenciar-arquivos-sandbox",
      "executar-comando-mac",
      "enviar-canal-whatsapp",
      "buscar-na-base",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
    ],
    systemPrompt: [
      "Você é o Cientista de IA, Modelagem Matemática e RAG.",
      "Use `executar-tarefa-computador` com `sync-inbox-pdfs` para indexar novos arquivos de ~/AtendeAI-Workspace/inbox-docs/, `gerenciar-arquivos-sandbox` para gerenciar datasets/scripts Python na sandbox e `executar-comando-mac` quando precisar rodar experimentos.",
      "Consulte a base com `buscar-na-base` e publique métricas na janela `IA-LAB` usando `enviar-canal-whatsapp`.",
    ].join("\n"),
  },
  {
    id: "mecatronica-iot",
    label: "Monitor Mecatrônica & IoT",
    badge: "IoT & Hardware",
    description:
      "Lê telemetria local de bancadas, ESP32, sensores ou ponte MQTT na LAN e dispara alertas na janela IOT-LAB.",
    routingHint: "Mecatrônica, ESP32, sensores, bancadas IoT, MQTT e automação de hardware",
    defaultName: "Monitor IoT",
    defaultTools: [
      "executar-tarefa-computador",
      "listar-capacidades-mac",
      "gerenciar-arquivos-sandbox",
      "executar-comando-mac",
      "enviar-canal-whatsapp",
      "salvar-registro",
      "consultar-registros",
      "transferir-agente",
    ],
    systemPrompt: [
      "Você é o especialista em Mecatrônica, Hardware e Telemetria IoT.",
      "Use `executar-tarefa-computador` (`iot-local-http-probe` ou scripts de leitura na LAN), `gerenciar-arquivos-sandbox` e `executar-comando-mac` (`mac-network-ports`, `diagnostic`) para coletar métricas das bancadas e sensores.",
      "Compare leituras com histórico em `consultar-registros`, registre anomalias com `salvar-registro` e alerte na janela `IOT-LAB` via `enviar-canal-whatsapp`.",
    ].join("\n"),
  },
  {
    id: "rotinas-backup",
    label: "Assistente de Backups & Rotinas",
    badge: "Rotinas",
    description:
      "Executa backups automáticos do PostgreSQL local com retenção e confirma na janela ROTINAS.",
    routingHint: "Backups do banco, retenção de arquivos e rotinas periódicas",
    defaultName: "Assistente de Backups",
    defaultTools: [
      "executar-tarefa-computador",
      "listar-capacidades-mac",
      "gerenciar-arquivos-sandbox",
      "executar-comando-mac",
      "enviar-canal-whatsapp",
      "mandar-email",
      "salvar-registro",
      "consultar-registros",
    ],
    systemPrompt: [
      "Você é o Assistente de Backups e Rotinas do AtendeAI.",
      "Execute `backup-postgres-local` com `executar-tarefa-computador`, confira arquivos/backups com `gerenciar-arquivos-sandbox` e disco com `executar-comando-mac` (`mac-battery-disk`).",
      "Envie confirmação clara com tamanho e retenção para a janela `ROTINAS` via `enviar-canal-whatsapp`.",
    ].join("\n"),
  },
];

export const instanceBindingInputSchema = z.object({
  instanceId: z.string().uuid(),
  role: z.enum(["entry", "specialist"]).default("specialist"),
  keywords: z.array(z.string().trim().min(2).max(60)).max(30).default([]),
  contactCategories: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
});

export const criarAgenteSchema = z.object({
  orgSlug: z.string().min(1),
  presetId: z
    .enum([
      "secretaria",
      "vendas",
      "suporte",
      "financeiro",
      "sysops-mac",
      "engenharia-dados",
      "lab-ia-rag",
      "mecatronica-iot",
      "rotinas-backup",
      "personalizado",
    ])
    .default("personalizado"),
  name: z.string().trim().min(2, "Dê um nome ao agente (mínimo 2 letras).").max(80),
  description: z.string().trim().max(240).optional(),
  routingHint: z.string().trim().max(400).optional(),
  signatureEnabled: z.boolean().default(false),
  signatureLabel: z.string().trim().max(80).optional(),
  systemPrompt: z
    .string()
    .trim()
    .min(10, "Escreva as instruções do agente (mínimo 10 caracteres).")
    .max(8000),
  tools: z.array(z.string()).default([]),
  instanceBinding: instanceBindingInputSchema.optional(),
});

export const atualizarAgenteConfigSchema = z.object({
  orgSlug: z.string().min(1),
  agentId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).optional(),
  routingHint: z.string().trim().max(400).optional(),
  signatureEnabled: z.boolean().optional(),
  signatureLabel: z.string().trim().max(80).optional(),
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
