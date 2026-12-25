-- Security Hardening, Immutable Audit Trail & LGPD Compliance (Lei nº 13.709/2018)

-- 1. Immutable security & LGPD audit log table
CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_type text NOT NULL DEFAULT 'system'
    CHECK (actor_type IN ('owner', 'admin', 'system', 'webhook', 'contact')),
  event_type text NOT NULL,
  severity text NOT NULL DEFAULT 'info'
    CHECK (severity IN ('info', 'warn', 'critical')),
  target_ref text,
  summary text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_org_created
  ON public.security_audit_logs (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_org_event
  ON public.security_audit_logs (organization_id, event_type);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admins read security audit logs" ON public.security_audit_logs;
CREATE POLICY "admins read security audit logs"
  ON public.security_audit_logs
  FOR SELECT
  USING (has_org_role(organization_id, ARRAY['owner'::org_role, 'admin'::org_role]));

DROP POLICY IF EXISTS "members insert security audit logs" ON public.security_audit_logs;
CREATE POLICY "members insert security audit logs"
  ON public.security_audit_logs
  FOR INSERT
  WITH CHECK (is_org_member(organization_id));

-- Deliberately no UPDATE or DELETE policies for authenticated users (immutable audit trail).

-- 2. LGPD transparency & retention settings on owner_personal_settings
ALTER TABLE public.owner_personal_settings
  ADD COLUMN IF NOT EXISTS lgpd_privacy_notice_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS lgpd_privacy_notice_text text,
  ADD COLUMN IF NOT EXISTS lgpd_dpo_contact text,
  ADD COLUMN IF NOT EXISTS lgpd_retention_messages_days integer NOT NULL DEFAULT 180,
  ADD COLUMN IF NOT EXISTS lgpd_retention_runs_days integer NOT NULL DEFAULT 90,
  ADD COLUMN IF NOT EXISTS lgpd_last_purge_at timestamptz;

-- 3. LGPD consent / opt-out / anonymization tracking on contacts & conversations
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS lgpd_consent_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS lgpd_opt_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS lgpd_anonymized_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'contacts_lgpd_consent_status_check'
  ) THEN
    ALTER TABLE public.contacts
      ADD CONSTRAINT contacts_lgpd_consent_status_check
      CHECK (lgpd_consent_status IN ('unknown', 'consented', 'opted_out', 'anonymized'));
  END IF;
END $$;

ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS lgpd_notice_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS lgpd_opted_out boolean NOT NULL DEFAULT false;

-- 4. Tighten RLS on private owner calendar settings & notification records
DROP POLICY IF EXISTS "members read owner personal settings" ON public.owner_personal_settings;
DROP POLICY IF EXISTS "admins read owner personal settings" ON public.owner_personal_settings;
CREATE POLICY "admins read owner personal settings"
  ON public.owner_personal_settings
  FOR SELECT
  USING (has_org_role(organization_id, ARRAY['owner'::org_role, 'admin'::org_role]));

DROP POLICY IF EXISTS "members manage owner agenda notifications" ON public.owner_agenda_notifications;
DROP POLICY IF EXISTS "admins manage owner agenda notifications" ON public.owner_agenda_notifications;
CREATE POLICY "admins manage owner agenda notifications"
  ON public.owner_agenda_notifications
  FOR ALL
  USING (has_org_role(organization_id, ARRAY['owner'::org_role, 'admin'::org_role]))
  WITH CHECK (has_org_role(organization_id, ARRAY['owner'::org_role, 'admin'::org_role]));

-- 5. Enforce DB-level idempotency for WhatsApp provider_msg_id (dedupe first if needed)
DELETE FROM public.whatsapp_messages m
USING (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY organization_id, provider_msg_id
           ORDER BY created_at ASC, id ASC
         ) AS rn
  FROM public.whatsapp_messages
  WHERE provider_msg_id IS NOT NULL
) d
WHERE m.id = d.id AND d.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_messages_org_provider_msg_unique
  ON public.whatsapp_messages (organization_id, provider_msg_id)
  WHERE provider_msg_id IS NOT NULL;
