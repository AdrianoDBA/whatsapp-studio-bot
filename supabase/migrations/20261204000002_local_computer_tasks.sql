-- =============================================================================
-- Local Mac computer task recipes (strict allowlist) and execution audit log
-- =============================================================================

create table if not exists public.local_task_recipes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,47}$'),
  name text not null,
  description text not null,
  category text not null check (category in ('sysops', 'data_engineering', 'ai_ml_rag', 'mechatronics_iot', 'backup_files')),
  risk_level text not null default 'read_only' check (risk_level in ('read_only', 'workspace_write', 'service_control')),
  runner text not null default 'builtin' check (runner in ('builtin', 'python_script', 'node_script')),
  command_spec jsonb not null default '{}'::jsonb,
  timeout_ms integer not null default 30000 check (timeout_ms between 1000 and 300000),
  max_output_bytes integer not null default 16384 check (max_output_bytes between 1024 and 131072),
  default_channel_code text,
  allow_owner_whatsapp boolean not null default true,
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, slug)
);

create index if not exists local_task_recipes_org_category_idx
  on public.local_task_recipes(organization_id, category, created_at desc);

grant select, insert, update, delete on public.local_task_recipes to authenticated, service_role;

alter table public.local_task_recipes enable row level security;

drop policy if exists "members read local_task_recipes" on public.local_task_recipes;
create policy "members read local_task_recipes"
  on public.local_task_recipes for select
  using (public.is_org_member(organization_id));

drop policy if exists "admins insert local_task_recipes" on public.local_task_recipes;
create policy "admins insert local_task_recipes"
  on public.local_task_recipes for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop policy if exists "admins update local_task_recipes" on public.local_task_recipes;
create policy "admins update local_task_recipes"
  on public.local_task_recipes for update
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]))
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop policy if exists "admins delete local_task_recipes" on public.local_task_recipes;
create policy "admins delete local_task_recipes"
  on public.local_task_recipes for delete
  using (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));

drop trigger if exists local_task_recipes_set_updated_at on public.local_task_recipes;
create trigger local_task_recipes_set_updated_at
  before update on public.local_task_recipes
  for each row execute function public.set_updated_at();

drop trigger if exists local_task_recipes_freeze_org_and_creator on public.local_task_recipes;
create trigger local_task_recipes_freeze_org_and_creator
  before update on public.local_task_recipes
  for each row execute function public.freeze_org_and_creator();

-- =============================================================================
-- Audit trail of every local computer task run (or blocked attempt / dry-run)
-- =============================================================================

create table if not exists public.local_task_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  recipe_id uuid references public.local_task_recipes(id) on delete set null,
  recipe_slug text not null,
  agent_id uuid references public.agents(id) on delete set null,
  triggered_by text not null check (triggered_by in ('panel', 'cron', 'owner_whatsapp', 'agent_tool')),
  mode text not null default 'real' check (mode in ('ensaio', 'real')),
  params jsonb not null default '{}'::jsonb,
  status text not null check (status in ('succeeded', 'failed', 'timeout', 'blocked', 'simulated')),
  exit_code integer,
  stdout_excerpt text,
  stderr_excerpt text,
  duration_ms integer not null default 0,
  notified_channel text,
  created_at timestamptz not null default now()
);

create index if not exists local_task_runs_org_created_idx
  on public.local_task_runs(organization_id, created_at desc);

create index if not exists local_task_runs_recipe_created_idx
  on public.local_task_runs(recipe_slug, created_at desc);

grant select, insert on public.local_task_runs to authenticated, service_role;

alter table public.local_task_runs enable row level security;

drop policy if exists "members read local_task_runs" on public.local_task_runs;
create policy "members read local_task_runs"
  on public.local_task_runs for select
  using (public.is_org_member(organization_id));

drop policy if exists "admins insert local_task_runs" on public.local_task_runs;
create policy "admins insert local_task_runs"
  on public.local_task_runs for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin']::public.org_role[]));
