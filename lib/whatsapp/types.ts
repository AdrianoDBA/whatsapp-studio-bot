export type WhatsAppProvider = "baileys" | "cloud_api";
export type WhatsAppStatus = "disconnected" | "connecting" | "connected" | "qr_ready";

export type WhatsAppInstance = {
  id: string;
  organization_id: string;
  session_key: string;
  agent_id: string | null;
  phone_number: string | null;
  instance_name: string | null;
  provider: WhatsAppProvider;
  status: WhatsAppStatus;
  bot_enabled: boolean;
  qr_code: string | null;
  cloud_phone_number_id: string | null;
  cloud_waba_id: string | null;
  cloud_access_token: string | null;
  connected_at: string | null;
  last_seen_at: string | null;
  owner_notify_phone?: string | null;
  notify_handoff?: boolean;
  notify_daily_summary?: boolean;
  auto_reminders_enabled?: boolean;
  auto_followup_enabled?: boolean;
  inactivity_reset_hours?: number;
  human_takeover_pause_minutes?: number;
  created_at: string;
  updated_at: string;
};
