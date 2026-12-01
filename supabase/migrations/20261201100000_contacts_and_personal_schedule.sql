-- Contacts directory + Owner personal schedule/weather settings + Personal appointment categories

-- 1. Contacts table for family, friends, VIP clients, and bot interaction mode
CREATE TABLE IF NOT EXISTS public.contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  phone text NOT NULL,
  phone_last8 text GENERATED ALWAYS AS (right(phone, 8)) STORED,
  name text NOT NULL,
  nickname text,
  category text NOT NULL DEFAULT 'outro'
    CHECK (category IN ('familiar', 'amigo', 'cliente_vip', 'cliente', 'outro')),
  relationship_label text,
  bot_mode text NOT NULL DEFAULT 'comercial'
    CHECK (bot_mode IN ('pessoal', 'avisar_dono', 'silencioso', 'comercial')),
  birthday date,
  personal_notes text,
  source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'whatsapp_sync', 'vcf_import', 'csv_import')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contacts_org_phone_uniq UNIQUE (organization_id, phone)
);

CREATE INDEX IF NOT EXISTS contacts_org_last8_idx
  ON public.contacts (organization_id, phone_last8);

CREATE INDEX IF NOT EXISTS contacts_org_category_idx
  ON public.contacts (organization_id, category);

CREATE TRIGGER contacts_set_updated_at
  BEFORE UPDATE ON public.contacts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.contacts TO authenticated;

ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members manage contacts"
  ON public.contacts
  USING (public.is_org_member(organization_id))
  WITH CHECK (public.is_org_member(organization_id));

-- 2. Owner personal settings (city for real weather, optional .ics feed, quick busy status)
CREATE TABLE IF NOT EXISTS public.owner_personal_settings (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  owner_display_name text,
  city_name text,
  city_lat double precision,
  city_lon double precision,
  timezone text NOT NULL DEFAULT 'America/Sao_Paulo',
  ics_calendar_url text,
  quick_status text NOT NULL DEFAULT 'automatico'
    CHECK (quick_status IN ('automatico', 'livre', 'ocupado', 'em_reuniao', 'dirigindo', 'almocando', 'viagem')),
  quick_status_note text,
  quick_status_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER owner_personal_settings_set_updated_at
  BEFORE UPDATE ON public.owner_personal_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.owner_personal_settings TO authenticated;

ALTER TABLE public.owner_personal_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read owner personal settings"
  ON public.owner_personal_settings
  FOR SELECT
  USING (public.is_org_member(organization_id));

CREATE POLICY "admins manage owner personal settings"
  ON public.owner_personal_settings
  FOR ALL
  USING (public.has_org_role(organization_id, ARRAY['owner'::public.org_role, 'admin'::public.org_role]))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner'::public.org_role, 'admin'::public.org_role]));

-- 3. Expand appointments.category to support personal/family appointments cleanly
DO $$
DECLARE
  c text;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.appointments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%category%'
  LOOP
    EXECUTE format('ALTER TABLE public.appointments DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_category_check
  CHECK (
    category IN (
      'atendimento',
      'reuniao',
      'avaliacao',
      'suporte',
      'entrega',
      'cobranca',
      'tarefa',
      'pessoal',
      'familia',
      'outro'
    )
  );
