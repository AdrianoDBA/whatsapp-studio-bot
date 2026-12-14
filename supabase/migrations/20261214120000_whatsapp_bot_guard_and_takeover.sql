-- Proteção anti-bot / anti-loop e pausa automática ao assumir conversa no WhatsApp (Human Takeover)

ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS bot_paused_until timestamptz NULL,
  ADD COLUMN IF NOT EXISTS pause_reason text NULL,
  ADD COLUMN IF NOT EXISTS pause_detail text NULL,
  ADD COLUMN IF NOT EXISTS last_loop_alert_at timestamptz NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_conversations_pause_reason_check'
  ) THEN
    ALTER TABLE public.whatsapp_conversations
      ADD CONSTRAINT whatsapp_conversations_pause_reason_check
      CHECK (pause_reason IS NULL OR pause_reason IN ('manual', 'human_takeover', 'bot_loop', 'handoff'));
  END IF;
END$$;

CREATE INDEX IF NOT EXISTS idx_whatsapp_conversations_paused_until
  ON public.whatsapp_conversations (organization_id, bot_paused_until)
  WHERE bot_paused = true AND bot_paused_until IS NOT NULL;

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS human_takeover_pause_minutes integer NOT NULL DEFAULT 120;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_instances_takeover_pause_check'
  ) THEN
    ALTER TABLE public.whatsapp_instances
      ADD CONSTRAINT whatsapp_instances_takeover_pause_check
      CHECK (human_takeover_pause_minutes >= 0 AND human_takeover_pause_minutes <= 10080);
  END IF;
END$$;
