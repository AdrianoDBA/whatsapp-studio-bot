-- Owner personal agenda reminders (morning briefing + advance offsets + optional macOS Calendar)
-- and anti-duplicate notification ledger.

-- 1. Extend owner_personal_settings with reminder preferences and macOS Calendar toggle
ALTER TABLE public.owner_personal_settings
  ADD COLUMN IF NOT EXISTS owner_reminders_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS owner_reminder_minutes integer[] NOT NULL DEFAULT ARRAY[60, 15],
  ADD COLUMN IF NOT EXISTS owner_morning_briefing_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS owner_morning_briefing_time text NOT NULL DEFAULT '08:00',
  ADD COLUMN IF NOT EXISTS use_macos_calendar boolean NOT NULL DEFAULT false;

-- 2. Deduplication ledger for owner agenda alerts (advance offsets + daily morning briefing)
CREATE TABLE IF NOT EXISTS public.owner_agenda_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  notify_kind text NOT NULL,
  event_title text NOT NULL,
  event_date date NOT NULL,
  event_time text,
  sent_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT owner_agenda_notifications_dedup_uniq UNIQUE (organization_id, event_key, notify_kind)
);

CREATE INDEX IF NOT EXISTS owner_agenda_notifications_org_date_idx
  ON public.owner_agenda_notifications (organization_id, event_date);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.owner_agenda_notifications TO authenticated;

ALTER TABLE public.owner_agenda_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "members manage owner agenda notifications" ON public.owner_agenda_notifications;
CREATE POLICY "members manage owner agenda notifications"
  ON public.owner_agenda_notifications
  USING (public.is_org_member(organization_id))
  WITH CHECK (public.is_org_member(organization_id));
