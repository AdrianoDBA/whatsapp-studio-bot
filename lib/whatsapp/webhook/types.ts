import type { runAgent } from "@/lib/agents/engine";
import type { CommandLevel } from "@/lib/computer/mac-commands";
import type { ResolvedContactRow } from "@/lib/personal/personal-context";
import type { InstanceTeamMember } from "@/lib/whatsapp/routing";

export const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;
export const MAX_MEDIA_BASE64_LEN = 7_500_000;

export type InstanceRouteRow = {
  id: string;
  session_key: string;
  agent_id: string | null;
  bot_enabled: boolean;
  cloud_access_token: string | null;
  phone_number?: string | null;
  owner_notify_phone?: string | null;
  human_takeover_pause_minutes?: number | null;
};

export type AgentConfigShape = {
  botActive?: boolean;
  enabled?: boolean;
  assistantName?: string;
  companyName?: string;
};

export type WebhookAgentRow = Parameters<typeof runAgent>[0]["agent"];

export type WebhookIncomingBody = {
  from?: unknown;
  resolvedPhone?: unknown;
  text?: string | { body?: string };
  message?: { body?: string };
  media?: { kind?: string; mimeType?: unknown; base64?: unknown };
  sessionId?: unknown;
  profile?: unknown;
  is_self_chat?: unknown;
  is_group?: unknown;
  from_me?: unknown;
  human_takeover?: unknown;
  phone_number_id?: unknown;
  phoneNumberId?: unknown;
  sender_participant?: unknown;
  group_participants_count?: unknown;
  group_subject?: unknown;
  name?: unknown;
  id?: unknown;
  entry?: Array<{
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: unknown };
        messages?: Array<{
          from?: unknown;
          id?: unknown;
          type?: string;
          audio?: { id?: unknown };
          image?: { id?: unknown; caption?: unknown };
          text?: { body?: unknown };
        }>;
        contacts?: Array<{ profile?: { name?: unknown } }>;
      };
    }>;
  }>;
};

export type TeamMemberWithRaw = InstanceTeamMember & {
  rawAgent: WebhookAgentRow;
};

export type AuthorizedGroupChannel = {
  id: string;
  code: string;
  name: string;
  default_agent_id: string | null;
  command_level: number;
  require_solo_group: boolean;
};

export type WebhookConversationRow = {
  id: string;
  bot_paused: boolean;
  bot_paused_until: string | null;
  pause_reason: string | null;
  last_loop_alert_at: string | null;
  handoff_status: string;
  active_agent_id: string | null;
  instance_id: string | null;
};

export type DebouncedReplyContext = {
  org: { id: string; slug: string; name: string };
  matchedInstance: InstanceRouteRow | undefined;
  activeSessionKey: string;
  conversation: WebhookConversationRow;
  from: string;
  contactPhone: string;
  senderName: string;
  cleanText: string;
  debounceKey: string;
  previousLastMessageAt: string | null;
  isSelfChat: boolean;
  isGroup: boolean;
  isOwnerSender: boolean;
  runAsUserId: string;
  matchedContact: ResolvedContactRow | null;
  authorizedGroupChannel: AuthorizedGroupChannel | null;
  authorizedCommandLevel: CommandLevel;
};
