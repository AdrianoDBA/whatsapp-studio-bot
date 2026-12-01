-- Multi-agent per-number Hub-and-Spoke teams, instant handoff, auto-reset,
-- message agent attribution, optional signatures, and per-agent document scoping.

-- 1. N:N team membership per WhatsApp instance (1 entry agent + N specialists)
CREATE TABLE IF NOT EXISTS public.whatsapp_instance_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'specialist' CHECK (role IN ('entry', 'specialist')),
  routing_hint text CHECK (routing_hint IS NULL OR char_length(routing_hint) <= 400),
  keywords text[] NOT NULL DEFAULT '{}'::text[],
  contact_categories text[] NOT NULL DEFAULT '{}'::text[],
  priority integer NOT NULL DEFAULT 100 CHECK (priority >= 0 AND priority <= 1000),
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_instance_agents_inst_agent_uniq UNIQUE (instance_id, agent_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_instance_agents_one_entry_idx
  ON public.whatsapp_instance_agents (instance_id)
  WHERE role = 'entry';

CREATE INDEX IF NOT EXISTS whatsapp_instance_agents_org_inst_idx
  ON public.whatsapp_instance_agents (organization_id, instance_id, priority ASC);

DROP TRIGGER IF EXISTS whatsapp_instance_agents_set_updated_at ON public.whatsapp_instance_agents;
CREATE TRIGGER whatsapp_instance_agents_set_updated_at
  BEFORE UPDATE ON public.whatsapp_instance_agents
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_instance_agents TO authenticated;

ALTER TABLE public.whatsapp_instance_agents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "members read whatsapp instance agents" ON public.whatsapp_instance_agents;
CREATE POLICY "members read whatsapp instance agents"
  ON public.whatsapp_instance_agents
  FOR SELECT
  USING (public.is_org_member(organization_id));

DROP POLICY IF EXISTS "admins manage whatsapp instance agents" ON public.whatsapp_instance_agents;
CREATE POLICY "admins manage whatsapp instance agents"
  ON public.whatsapp_instance_agents
  FOR ALL
  USING (public.has_org_role(organization_id, ARRAY['owner'::public.org_role, 'admin'::public.org_role]))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner'::public.org_role, 'admin'::public.org_role]));

-- 2. Additive columns for lifecycle, attribution, signature, and document scoping
ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS inactivity_reset_hours integer NOT NULL DEFAULT 12
  CHECK (inactivity_reset_hours >= 0 AND inactivity_reset_hours <= 720);

ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS active_agent_assigned_at timestamptz;

ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS handoff_summary text;

ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL;

ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS agent_name text;

ALTER TABLE public.agents
  ADD COLUMN IF NOT EXISTS routing_hint text
  CHECK (routing_hint IS NULL OR char_length(routing_hint) <= 400);

ALTER TABLE public.agents
  ADD COLUMN IF NOT EXISTS signature_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.agents
  ADD COLUMN IF NOT EXISTS signature_label text
  CHECK (signature_label IS NULL OR char_length(signature_label) <= 80);

ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS allowed_agent_ids uuid[];

-- 3. Backfill existing WhatsApp instances into whatsapp_instance_agents as 'entry'
INSERT INTO public.whatsapp_instance_agents (
  organization_id,
  instance_id,
  agent_id,
  role,
  routing_hint,
  priority,
  is_enabled
)
SELECT
  wi.organization_id,
  wi.id,
  COALESCE(
    wi.agent_id,
    (
      SELECT a.id
      FROM public.agents a
      WHERE a.organization_id = wi.organization_id
      ORDER BY (a.slug = 'atendimento') DESC, (a.status = 'active') DESC, a.created_at ASC
      LIMIT 1
    )
  ) AS resolved_agent_id,
  'entry',
  'Recepção inicial e triagem do número',
  0,
  true
FROM public.whatsapp_instances wi
WHERE COALESCE(
  wi.agent_id,
  (
    SELECT a.id
    FROM public.agents a
    WHERE a.organization_id = wi.organization_id
    ORDER BY (a.slug = 'atendimento') DESC, (a.status = 'active') DESC, a.created_at ASC
    LIMIT 1
  )
) IS NOT NULL
ON CONFLICT (instance_id, agent_id) DO NOTHING;

-- 4. Upgrade match_document_chunks_hybrid with optional _agent_id scope filter
-- Drop the 6-arg signature first so PostgREST/Postgres never sees an ambiguous overload.
DROP FUNCTION IF EXISTS public.match_document_chunks_hybrid(uuid, uuid, text, text, integer, real);

CREATE OR REPLACE FUNCTION public.match_document_chunks_hybrid(
  _organization_id uuid,
  _knowledge_base_id uuid DEFAULT NULL::uuid,
  _query_text text DEFAULT ''::text,
  _embedding text DEFAULT NULL::text,
  _limite integer DEFAULT 5,
  _min_similarity real DEFAULT 0.25,
  _agent_id uuid DEFAULT NULL::uuid
)
RETURNS TABLE(
  chunk_id uuid,
  document_id uuid,
  document_title text,
  knowledge_base_id uuid,
  seq integer,
  content text,
  similarity real
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
SET row_security TO 'off'
AS $function$
declare
  v_vec vector(1536);
  v_has_vec boolean := false;
  v_tsq tsquery;
  v_has_tsq boolean := false;
  v_limite integer := greatest(least(coalesce(_limite, 5), 20), 1);
  v_min real := greatest(least(coalesce(_min_similarity, 0.25), 1), 0);
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  if _organization_id is null or not public.is_org_member(_organization_id) then
    raise exception 'not a member of this organization';
  end if;

  if _embedding is not null and _embedding <> '' then
    begin
      v_vec := _embedding::vector(1536);
      v_has_vec := true;
    exception when others then
      raise exception 'invalid embedding';
    end;
  end if;

  if _query_text is not null and btrim(_query_text) <> '' then
    v_tsq := plainto_tsquery('portuguese', _query_text);
    v_has_tsq := (v_tsq is not null and v_tsq::text <> '');
  end if;

  if not v_has_vec and not v_has_tsq then
    return;
  end if;

  return query
  with scored as (
    select c.id as chunk_id,
           c.document_id,
           d.title as document_title,
           c.knowledge_base_id,
           c.seq,
           c.content,
           case
             when v_has_vec then greatest(0::real, (1 - (c.embedding <=> v_vec))::real)
             else 0::real
           end as vec_sim,
           case
             when v_has_tsq and c.fts @@ v_tsq then ts_rank_cd(c.fts, v_tsq)::real
             else 0::real
           end as txt_rank
      from public.document_chunks c
      join public.documents d on d.id = c.document_id
     where c.organization_id = _organization_id
       and (_knowledge_base_id is null or c.knowledge_base_id = _knowledge_base_id)
       and (
         _agent_id is null
         or d.allowed_agent_ids is null
         or cardinality(d.allowed_agent_ids) = 0
         or _agent_id = any(d.allowed_agent_ids)
       )
       and (
         (v_has_vec and (1 - (c.embedding <=> v_vec))::real >= v_min)
         or (v_has_tsq and c.fts @@ v_tsq)
       )
  )
  select s.chunk_id,
         s.document_id,
         s.document_title,
         s.knowledge_base_id,
         s.seq,
         s.content,
         least(1::real, (s.vec_sim + case when s.txt_rank > 0 then least(0.25::real, s.txt_rank * 0.25::real) else 0::real end))::real as similarity
    from scored s
   order by (
     s.vec_sim * 0.75 +
     case when s.txt_rank > 0 then least(1::real, s.txt_rank) * 0.25 else 0::real end
   ) desc
   limit v_limite;
end;
$function$;

GRANT EXECUTE ON FUNCTION public.match_document_chunks_hybrid(uuid, uuid, text, text, integer, real, uuid) TO authenticated;
