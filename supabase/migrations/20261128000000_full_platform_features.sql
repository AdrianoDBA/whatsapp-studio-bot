-- =============================================================================
-- Plataforma Completa: RAG Híbrido Local PT-BR, Inbox WhatsApp, Agenda Real,
-- Catálogo de Serviços, Notificações do Dono, Cota Gratuita e Super Admin.
-- =============================================================================

-- 1. RAG Híbrido PT-BR em document_chunks + padrão local em knowledge_bases
-- -----------------------------------------------------------------------------
alter table public.document_chunks
  add column if not exists fts tsvector
  generated always as (to_tsvector('portuguese', coalesce(content, ''))) stored;

create index if not exists idx_document_chunks_fts
  on public.document_chunks using gin (fts);

alter table public.knowledge_bases
  alter column embedding_model set default 'local:multilingual-e5-small';

drop function if exists public.match_document_chunks_hybrid(uuid, uuid, text, text, integer, real);

create or replace function public.match_document_chunks_hybrid(
  _organization_id uuid,
  _knowledge_base_id uuid default null,
  _query_text text default '',
  _embedding text default null,
  _limite integer default 5,
  _min_similarity real default 0.25
)
returns table (
  chunk_id uuid,
  document_id uuid,
  document_title text,
  knowledge_base_id uuid,
  seq integer,
  content text,
  similarity real
)
language plpgsql
security definer
stable
set search_path = public, extensions, pg_temp
set row_security = off
as $$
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
$$;

revoke execute on function public.match_document_chunks_hybrid(uuid, uuid, text, text, integer, real)
  from public, anon;
grant execute on function public.match_document_chunks_hybrid(uuid, uuid, text, text, integer, real)
  to authenticated;

-- 2. Conversas e Mensagens do WhatsApp (Memória + Inbox + Transbordo)
-- -----------------------------------------------------------------------------
create table if not exists public.whatsapp_conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_phone text not null,
  contact_jid text not null,
  contact_name text,
  bot_paused boolean not null default false,
  handoff_status text not null default 'none'
    check (handoff_status in ('none', 'requested', 'in_progress', 'resolved')),
  handoff_reason text,
  handoff_requested_at timestamptz,
  last_message_at timestamptz not null default now(),
  last_message_preview text,
  unread_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_conversations_org_phone_uniq unique (organization_id, contact_phone)
);

create index if not exists idx_whatsapp_conversations_org_last
  on public.whatsapp_conversations (organization_id, last_message_at desc);

create index if not exists idx_whatsapp_conversations_org_handoff
  on public.whatsapp_conversations (organization_id, handoff_status);

revoke all on public.whatsapp_conversations from anon, authenticated;
grant select, insert, update, delete on public.whatsapp_conversations to authenticated;
grant select, insert, update, delete on public.whatsapp_conversations to service_role;

alter table public.whatsapp_conversations enable row level security;

drop policy if exists "members manage whatsapp conversations" on public.whatsapp_conversations;
create policy "members manage whatsapp conversations"
  on public.whatsapp_conversations for all
  using (public.is_org_member(organization_id))
  with check (public.is_org_member(organization_id));

drop trigger if exists whatsapp_conversations_set_updated_at on public.whatsapp_conversations;
create trigger whatsapp_conversations_set_updated_at
  before update on public.whatsapp_conversations
  for each row execute function public.set_updated_at();

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.whatsapp_conversations(id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  sender_type text not null check (sender_type in ('contact', 'ai', 'human')),
  content text not null,
  provider_msg_id text,
  agent_run_id uuid references public.agent_runs(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_whatsapp_messages_conv_created
  on public.whatsapp_messages (conversation_id, created_at desc);

create index if not exists idx_whatsapp_messages_org
  on public.whatsapp_messages (organization_id, created_at desc);

revoke all on public.whatsapp_messages from anon, authenticated;
grant select, insert, update, delete on public.whatsapp_messages to authenticated;
grant select, insert, update, delete on public.whatsapp_messages to service_role;

alter table public.whatsapp_messages enable row level security;

drop policy if exists "members manage whatsapp messages" on public.whatsapp_messages;
create policy "members manage whatsapp messages"
  on public.whatsapp_messages for all
  using (public.is_org_member(organization_id))
  with check (public.is_org_member(organization_id));

-- 3. Agenda & Reservas Reais (availability_rules + appointments)
-- -----------------------------------------------------------------------------
create table if not exists public.availability_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  day_of_week integer not null check (day_of_week between 0 and 6),
  start_time time not null default '09:00',
  end_time time not null default '18:00',
  slot_duration_minutes integer not null default 60 check (slot_duration_minutes between 15 and 480),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint availability_rules_org_day_uniq unique (organization_id, day_of_week)
);

revoke all on public.availability_rules from anon, authenticated;
grant select, insert, update, delete on public.availability_rules to authenticated;
grant select, insert, update, delete on public.availability_rules to service_role;

alter table public.availability_rules enable row level security;

drop policy if exists "members read availability rules" on public.availability_rules;
create policy "members read availability rules"
  on public.availability_rules for select
  using (public.is_org_member(organization_id));

drop policy if exists "admins manage availability rules" on public.availability_rules;
create policy "admins manage availability rules"
  on public.availability_rules for all
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]))
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop trigger if exists availability_rules_set_updated_at on public.availability_rules;
create trigger availability_rules_set_updated_at
  before update on public.availability_rules
  for each row execute function public.set_updated_at();

create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  protocol text not null,
  client_name text not null,
  client_phone text not null,
  service_name text not null default 'Atendimento Geral',
  scheduled_date date not null,
  scheduled_time time not null,
  duration_minutes integer not null default 60 check (duration_minutes > 0),
  status text not null default 'confirmed'
    check (status in ('confirmed', 'pending', 'cancelled', 'completed')),
  notes text,
  conversation_id uuid references public.whatsapp_conversations(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointments_org_protocol_uniq unique (organization_id, protocol)
);

create index if not exists idx_appointments_org_date
  on public.appointments (organization_id, scheduled_date, scheduled_time);

revoke all on public.appointments from anon, authenticated;
grant select, insert, update, delete on public.appointments to authenticated;
grant select, insert, update, delete on public.appointments to service_role;

alter table public.appointments enable row level security;

drop policy if exists "members manage appointments" on public.appointments;
create policy "members manage appointments"
  on public.appointments for all
  using (public.is_org_member(organization_id))
  with check (public.is_org_member(organization_id));

drop trigger if exists appointments_set_updated_at on public.appointments;
create trigger appointments_set_updated_at
  before update on public.appointments
  for each row execute function public.set_updated_at();

-- 4. Catálogo Estruturado de Serviços e Orçamentos (service_items)
-- -----------------------------------------------------------------------------
create table if not exists public.service_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  description text,
  price_cents integer not null default 0 check (price_cents >= 0),
  duration_minutes integer not null default 60 check (duration_minutes > 0),
  is_addon boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_service_items_org_active
  on public.service_items (organization_id, is_active, is_addon);

revoke all on public.service_items from anon, authenticated;
grant select, insert, update, delete on public.service_items to authenticated;
grant select, insert, update, delete on public.service_items to service_role;

alter table public.service_items enable row level security;

drop policy if exists "members read service items" on public.service_items;
create policy "members read service items"
  on public.service_items for select
  using (public.is_org_member(organization_id));

drop policy if exists "admins manage service items" on public.service_items;
create policy "admins manage service items"
  on public.service_items for all
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]))
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop trigger if exists service_items_set_updated_at on public.service_items;
create trigger service_items_set_updated_at
  before update on public.service_items
  for each row execute function public.set_updated_at();

-- 5. Notificações no WhatsApp do Dono + Entrega 'whatsapp_dono' em Schedules
-- -----------------------------------------------------------------------------
alter table public.whatsapp_instances
  add column if not exists owner_notify_phone text,
  add column if not exists notify_handoff boolean not null default true,
  add column if not exists notify_daily_summary boolean not null default true;

alter table public.schedules drop constraint if exists schedules_entrega_check;
alter table public.schedules add constraint schedules_entrega_check check (
  jsonb_typeof(entrega) = 'object'
  and entrega ? 'tipo'
  and entrega ->> 'tipo' in ('nenhuma', 'email', 'conexao', 'whatsapp_dono')
);

-- 6. RPCs: Cota Diária Gemini Gratuita & Visão Super Admin de Workspaces
-- -----------------------------------------------------------------------------
create or replace function public.get_daily_ai_requests(_organization_id uuid)
returns integer
language plpgsql
security definer
stable
set search_path = public, pg_temp
set row_security = off
as $$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_count integer := 0;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  if _organization_id is null or not public.is_org_member(_organization_id) then
    raise exception 'not a member of this organization';
  end if;

  select count(*)::integer into v_count
    from public.agent_runs
   where organization_id = _organization_id
     and (created_at at time zone 'America/Sao_Paulo')::date = v_today;

  return coalesce(v_count, 0);
end;
$$;

revoke execute on function public.get_daily_ai_requests(uuid) from public, anon;
grant execute on function public.get_daily_ai_requests(uuid) to authenticated;

drop function if exists public.get_platform_workspaces_overview();

create or replace function public.get_platform_workspaces_overview()
returns table (
  organization_id uuid,
  name text,
  slug text,
  created_at timestamptz,
  member_count integer,
  whatsapp_status text,
  whatsapp_phone text,
  bot_enabled boolean,
  active_model text,
  docs_count integer,
  appointments_count integer,
  month_runs integer,
  month_spent_micros bigint
)
language plpgsql
security definer
stable
set search_path = public, pg_temp
set row_security = off
as $$
declare
  v_month_start date := date_trunc('month', (now() at time zone 'America/Sao_Paulo')::date)::date;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  if not public.is_platform_admin() then
    raise exception 'platform admin required';
  end if;

  return query
  select o.id as organization_id,
         o.name,
         o.slug,
         o.created_at,
         coalesce((select count(*)::integer from public.memberships m where m.organization_id = o.id), 0) as member_count,
         coalesce(wi.status, 'disconnected') as whatsapp_status,
         wi.phone_number as whatsapp_phone,
         coalesce(wi.bot_enabled, true) as bot_enabled,
         (
           select a.model
             from public.agents a
            where a.organization_id = o.id
            order by (a.slug = 'atendimento') desc, a.created_at asc
            limit 1
         ) as active_model,
         coalesce((select count(*)::integer from public.documents d where d.organization_id = o.id and d.status = 'ready'), 0) as docs_count,
         coalesce((select count(*)::integer from public.appointments ap where ap.organization_id = o.id and ap.status in ('confirmed', 'pending')), 0) as appointments_count,
         coalesce((
           select count(*)::integer
             from public.agent_runs ar
            where ar.organization_id = o.id
              and (ar.created_at at time zone 'America/Sao_Paulo')::date >= v_month_start
         ), 0) as month_runs,
         coalesce((
           select sum(s.agent_micros + s.embedding_micros)::bigint
             from public.org_ai_spend s
            where s.organization_id = o.id
              and s.day >= v_month_start
         ), 0::bigint) as month_spent_micros
    from public.organizations o
    left join public.whatsapp_instances wi on wi.organization_id = o.id
   order by o.created_at desc;
end;
$$;

revoke execute on function public.get_platform_workspaces_overview() from public, anon;
grant execute on function public.get_platform_workspaces_overview() to authenticated;
