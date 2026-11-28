-- =============================================================================
-- Upgrades P1 a P4: .docx no RAG, bloqueios de datas, lembretes 24h/2h e CRM
-- =============================================================================

-- 1. Storage: aceitar .docx no bucket knowledge-docs
update storage.buckets
   set allowed_mime_types = array[
     'application/pdf',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'text/plain',
     'text/markdown',
     'text/csv'
   ]
 where id = 'knowledge-docs';

-- 2. Bloqueios de datas específicas (feriados, folgas, eventos externos)
create table if not exists public.blocked_dates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  blocked_date date not null,
  reason text,
  created_at timestamptz not null default now(),
  constraint blocked_dates_org_date_uniq unique (organization_id, blocked_date)
);

create index if not exists idx_blocked_dates_org_date
  on public.blocked_dates (organization_id, blocked_date);

revoke all on public.blocked_dates from anon, authenticated;
grant select, insert, delete on public.blocked_dates to authenticated;
grant select, insert, delete on public.blocked_dates to service_role;

alter table public.blocked_dates enable row level security;

drop policy if exists "members read blocked dates" on public.blocked_dates;
create policy "members read blocked dates"
  on public.blocked_dates for select
  using (public.is_org_member(organization_id));

drop policy if exists "admins manage blocked dates" on public.blocked_dates;
create policy "admins manage blocked dates"
  on public.blocked_dates for all
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]))
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

-- 3. Lembretes automáticos 24h / 2h antes nas reservas
alter table public.appointments
  add column if not exists reminder_24h_sent_at timestamptz,
  add column if not exists reminder_2h_sent_at timestamptz;

create index if not exists idx_appointments_reminders_pending
  on public.appointments (scheduled_date, scheduled_time)
  where status = 'confirmed';

-- 4. Mini-CRM & Follow-up automático nas conversas de WhatsApp
alter table public.whatsapp_conversations
  add column if not exists lead_stage text not null default 'novo'
    check (lead_stage in ('novo', 'orcamento', 'agendado', 'concluido', 'perdido')),
  add column if not exists lead_notes text,
  add column if not exists followup_sent_at timestamptz;

create index if not exists idx_whatsapp_conversations_lead_stage
  on public.whatsapp_conversations (organization_id, lead_stage);

-- 5. Controles de rotinas automáticas na instância do WhatsApp
alter table public.whatsapp_instances
  add column if not exists auto_reminders_enabled boolean not null default true,
  add column if not exists auto_followup_enabled boolean not null default false;
