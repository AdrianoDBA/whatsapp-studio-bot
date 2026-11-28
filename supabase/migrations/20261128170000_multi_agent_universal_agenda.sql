-- Multi-agent routing (same & multiple WhatsApp numbers) + Universal Agenda & Agent Records

-- 1. Enable multiple WhatsApp instances per workspace with per-number agent binding
ALTER TABLE public.whatsapp_instances
  DROP CONSTRAINT IF EXISTS whatsapp_instances_org_uniq;

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS session_key text;

UPDATE public.whatsapp_instances
SET session_key = organization_id::text
WHERE session_key IS NULL;

ALTER TABLE public.whatsapp_instances
  ALTER COLUMN session_key SET NOT NULL;

ALTER TABLE public.whatsapp_instances
  ADD CONSTRAINT whatsapp_instances_org_session_uniq UNIQUE (organization_id, session_key);

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS whatsapp_instances_org_created_idx
  ON public.whatsapp_instances (organization_id, created_at ASC);

-- 2. Track active specialist agent & source instance per WhatsApp conversation
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS active_agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL;

ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS instance_id uuid REFERENCES public.whatsapp_instances(id) ON DELETE SET NULL;

-- 3. Make appointments universal for any agent + structured metadata
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'atendimento'
  CHECK (category IN ('atendimento', 'reuniao', 'avaliacao', 'suporte', 'entrega', 'cobranca', 'tarefa', 'outro'));

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS appointments_org_agent_date_idx
  ON public.appointments (organization_id, agent_id, scheduled_date);

-- 4. Universal structured storage table for ANY agent (leads, tickets, quotes, intake forms, notes, etc.)
CREATE TABLE IF NOT EXISTS public.agent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  conversation_id uuid REFERENCES public.whatsapp_conversations(id) ON DELETE SET NULL,
  appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL,
  record_type text NOT NULL DEFAULT 'anotacao'
    CHECK (record_type IN ('lead', 'orcamento', 'ticket', 'pedido', 'ficha', 'cobranca', 'anotacao', 'outro')),
  title text NOT NULL,
  contact_name text,
  contact_phone text,
  summary text,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'aberto'
    CHECK (status IN ('aberto', 'em_andamento', 'concluido', 'arquivado')),
  due_date date,
  due_time time,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS agent_records_org_created_idx
  ON public.agent_records (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS agent_records_org_agent_type_idx
  ON public.agent_records (organization_id, agent_id, record_type);

CREATE INDEX IF NOT EXISTS agent_records_org_phone_idx
  ON public.agent_records (organization_id, contact_phone);

CREATE TRIGGER agent_records_set_updated_at
  BEFORE UPDATE ON public.agent_records
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_records TO authenticated;

ALTER TABLE public.agent_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members manage agent records"
  ON public.agent_records
  USING (public.is_org_member(organization_id))
  WITH CHECK (public.is_org_member(organization_id));
