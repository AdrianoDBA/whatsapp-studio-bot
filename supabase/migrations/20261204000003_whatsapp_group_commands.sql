-- =============================================================================
-- WhatsApp Group Command Rooms (Levels 1/2/3), Solo-Group Lock, Kill-Switch & 2FA
-- =============================================================================

alter table public.whatsapp_channels
  add column if not exists command_level smallint not null default 1 check (command_level in (1, 2, 3)),
  add column if not exists require_solo_group boolean not null default true;

alter table public.owner_personal_settings
  add column if not exists remote_whatsapp_commands_enabled boolean not null default true;

create table if not exists public.local_command_approvals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel_id uuid references public.whatsapp_channels(id) on delete set null,
  agent_id uuid references public.agents(id) on delete set null,
  confirmation_code text not null check (confirmation_code ~ '^[0-9]{4}$'),
  command_summary text not null,
  runner_kind text not null check (runner_kind in ('level2_action', 'terminal_zsh', 'python_inline', 'open_app', 'docker_action')),
  command_payload jsonb not null default '{}'::jsonb,
  working_dir text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'executed', 'rejected', 'expired', 'failed')),
  result_stdout text,
  result_stderr text,
  exit_code integer,
  expires_at timestamptz not null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists local_command_approvals_org_status_idx
  on public.local_command_approvals(organization_id, status, expires_at desc);

create index if not exists local_command_approvals_channel_code_idx
  on public.local_command_approvals(channel_id, confirmation_code, status);

grant select, insert, update, delete on public.local_command_approvals to authenticated, service_role;

alter table public.local_command_approvals enable row level security;

drop policy if exists "members read local_command_approvals" on public.local_command_approvals;
create policy "members read local_command_approvals"
  on public.local_command_approvals for select
  using (public.is_org_member(organization_id));

drop policy if exists "admins insert local_command_approvals" on public.local_command_approvals;
create policy "admins insert local_command_approvals"
  on public.local_command_approvals for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop policy if exists "admins update local_command_approvals" on public.local_command_approvals;
create policy "admins update local_command_approvals"
  on public.local_command_approvals for update
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]))
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop policy if exists "admins delete local_command_approvals" on public.local_command_approvals;
create policy "admins delete local_command_approvals"
  on public.local_command_approvals for delete
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));
