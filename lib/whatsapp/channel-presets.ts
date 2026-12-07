export type WhatsAppChannelTargetType = "group" | "contact" | "owner";
export type WhatsAppChannelPriority = "info" | "alerta" | "critico";

export type WhatsAppChannel = {
  id: string;
  organization_id: string;
  code: string;
  name: string;
  description: string | null;
  target_type: WhatsAppChannelTargetType;
  target_jid: string;
  instance_id: string | null;
  default_agent_id: string | null;
  default_agent_name?: string | null;
  default_agent_slug?: string | null;
  signature_prefix: string | null;
  allow_inbound_commands: boolean;
  command_level: 1 | 2 | 3;
  require_solo_group: boolean;
  is_active: boolean;
  rate_limit_per_hour: number;
  created_at: string;
  updated_at: string;
};

export type WhatsAppChannelDelivery = {
  id: string;
  channel_id: string;
  channel_code?: string;
  channel_name?: string;
  agent_id: string | null;
  priority: WhatsAppChannelPriority;
  message_preview: string;
  status: "sent" | "failed" | "rate_limited" | "simulated";
  error_message: string | null;
  created_at: string;
};

export type GatewayGroupInfo = {
  id: string;
  subject: string;
  participantsCount: number;
  creation: number | null;
};

export type ChannelSuggestedPreset = {
  code: string;
  name: string;
  description: string;
  signaturePrefix: string;
  defaultCommandLevel: 1 | 2 | 3;
  defaultRequireSoloGroup: boolean;
};

export const CHANNEL_PRESETS: readonly ChannelSuggestedPreset[] = [
  {
    code: "MAC-OPS",
    name: "Alertas do Mac",
    description: "Saúde do sistema, Docker, logs e alertas de infraestrutura local.",
    signaturePrefix: "🖥️ [Guardião do Mac]",
    defaultCommandLevel: 3,
    defaultRequireSoloGroup: true,
  },
  {
    code: "DADOS-ETL",
    name: "Engenharia & Dados",
    description: "Execuções de pipelines ETL, SQL e validação de datasets.",
    signaturePrefix: "📊 [Engenharia & Dados]",
    defaultCommandLevel: 2,
    defaultRequireSoloGroup: true,
  },
  {
    code: "IA-LAB",
    name: "Lab IA & Matemática",
    description: "Treinos de ML/DL, benchmarks RAG e ingestão automática de PDFs.",
    signaturePrefix: "🧠 [Lab IA & Matemática]",
    defaultCommandLevel: 2,
    defaultRequireSoloGroup: true,
  },
  {
    code: "IOT-LAB",
    name: "Mecatrônica & IoT",
    description: "Telemetria de bancadas, ESP32/MQTT e alertas de hardware.",
    signaturePrefix: "🤖 [Mecatrônica & IoT]",
    defaultCommandLevel: 2,
    defaultRequireSoloGroup: true,
  },
  {
    code: "ROTINAS",
    name: "Backups & Rotinas",
    description: "Backups do banco, status Git e relatórios periódicos.",
    signaturePrefix: "📁 [Rotinas & Backups]",
    defaultCommandLevel: 2,
    defaultRequireSoloGroup: true,
  },
];
