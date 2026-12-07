-- =============================================================================
-- Multi-window WhatsApp channels routed by channel code or agent ID
-- =============================================================================

create table if not exists public.whatsapp_channels (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
  name text not null,
  description text,
  target_type text not null default 'group' check (target_type in ('group', 'contact', 'owner')),
  target_jid text not null,
  instance_id uuid references public.whatsapp_instances(id) on delete set null,
  default_agent_id uuid references public.agents(id) on delete set null,
  signature_prefix text,
  allow_inbound_commands boolean not null default false,
  is_active boolean not null default true,
  rate_limit_per_hour integer not null default 30 check (rate_limit_per_hour between 1 and 500),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, code)
);

create index if not exists whatsapp_channels_org_code_idx
  on public.whatsapp_channels(organization_id, code);

create index if not exists whatsapp_channels_org_agent_idx
  on public.whatsapp_channels(organization_id, default_agent_id);

create index if not exists whatsapp_channels_org_jid_idx
  on public.whatsapp_channels(organization_id, target_jid);

grant select, insert, update, delete on public.whatsapp_channels to authenticated, service_role;

alter table public.whatsapp_channels enable row level security;

drop policy if exists "members read whatsapp_channels" on public.whatsapp_channels;
create policy "members read whatsapp_channels"
  on public.whatsapp_channels for select
  using (public.is_org_member(organization_id));

drop policy if exists "admins insert whatsapp_channels" on public.whatsapp_channels;
create policy "admins insert whatsapp_channels"
  on public.whatsapp_channels for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop policy if exists "admins update whatsapp_channels" on public.whatsapp_channels;
create policy "admins update whatsapp_channels"
  on public.whatsapp_channels for update
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]))
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop policy if exists "admins delete whatsapp_channels" on public.whatsapp_channels;
create policy "admins delete whatsapp_channels"
  on public.whatsapp_channels for delete
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop trigger if exists whatsapp_channels_set_updated_at on public.whatsapp_channels;
create trigger whatsapp_channels_set_updated_at
  before update on public.whatsapp_channels
  for each row execute function public.set_updated_at();

drop trigger if exists whatsapp_channels_freeze_org_and_creator on public.whatsapp_channels;
create trigger whatsapp_channels_freeze_org_and_creator
  before update on public.whatsapp_channels
  for each row execute function public.freeze_org_and_creator();

-- =============================================================================
-- Delivery audit log for multi-window WhatsApp channels (also used for rate limit)
-- =============================================================================

create table if not exists public.whatsapp_channel_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel_id uuid not null references public.whatsapp_channels(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete set null,
  priority text not null default 'info' check (priority in ('info', 'alerta', 'critico')),
  message_preview text not null,
  status text not null check (status in ('sent', 'failed', 'rate_limited', 'simulated')),
  error_message text,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_channel_deliveries_channel_created_idx
  on public.whatsapp_channel_deliveries(channel_id, created_at desc);

create index if not exists whatsapp_channel_deliveries_org_created_idx
  on public.whatsapp_channel_deliveries(organization_id, created_at desc);

grant select, insert on public.whatsapp_channel_deliveries to authenticated, service_role;

alter table public.whatsapp_channel_deliveries enable row level security;

drop policy if exists "members read whatsapp_channel_deliveries" on public.whatsapp_channel_deliveries;
create policy "members read whatsapp_channel_deliveries"
  on public.whatsapp_channel_deliveries for select
  using (public.is_org_member(organization_id));

drop policy if exists "admins insert whatsapp_channel_deliveries" on public.whatsapp_channel_deliveries;
create policy "admins insert whatsapp_channel_deliveries"
  on public.whatsapp_channel_deliveries for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));
