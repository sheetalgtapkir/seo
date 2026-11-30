-- =============================================================================
-- Migration: Single Page Audit - audit_jobs table + private screenshot bucket
-- =============================================================================
-- Access model:
--   * RLS is enabled on audit_jobs with NO policies, so the anon and
--     authenticated roles cannot read or write any rows.
--   * Only the server (service_role key, which bypasses RLS) can access data.
--   * The audit-screenshots bucket is private and has NO storage policies, so
--     files are reachable only via the service role or server-issued signed URLs.
-- This script is idempotent and safe to re-run.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. audit_jobs table
-- -----------------------------------------------------------------------------
create table if not exists public.audit_jobs (
  id            uuid        primary key default gen_random_uuid(),
  url           text        not null,
  state         text        not null default 'queued'
                            constraint audit_jobs_state_check
                            check (state in ('queued', 'running', 'done', 'error')),
  progress      jsonb       not null default '[]'::jsonb,
  error         text,
  report        jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  heartbeat_at  timestamptz,
  expires_at    timestamptz not null default (now() + interval '7 days')
);

comment on table  public.audit_jobs              is 'Single Page Audit jobs. Server-only access (service role).';
comment on column public.audit_jobs.state        is 'queued | running | done | error';
comment on column public.audit_jobs.progress     is 'Incremental progress payload written by the worker.';
comment on column public.audit_jobs.report       is 'Final audit report payload (set when state = done).';
comment on column public.audit_jobs.heartbeat_at is 'Last liveness ping from the worker; used to detect stale running jobs.';
comment on column public.audit_jobs.expires_at   is 'When the job and its artifacts may be purged.';

-- -----------------------------------------------------------------------------
-- 2. Indexes
-- -----------------------------------------------------------------------------
create index if not exists audit_jobs_state_idx
  on public.audit_jobs (state);

-- Stale-job detection only cares about running jobs, so keep this index small.
create index if not exists audit_jobs_heartbeat_at_running_idx
  on public.audit_jobs (heartbeat_at)
  where state = 'running';

create index if not exists audit_jobs_expires_at_idx
  on public.audit_jobs (expires_at);

-- -----------------------------------------------------------------------------
-- 3. Keep updated_at current on every UPDATE
-- -----------------------------------------------------------------------------
create or replace function public.audit_jobs_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists audit_jobs_set_updated_at on public.audit_jobs;
create trigger audit_jobs_set_updated_at
  before update on public.audit_jobs
  for each row
  execute function public.audit_jobs_set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Row Level Security: enabled, no policies => no anon/authenticated access
-- -----------------------------------------------------------------------------
alter table public.audit_jobs enable row level security;

-- Defense in depth: also strip table-level grants from public-facing roles.
revoke all on table public.audit_jobs from anon, authenticated;
revoke all on function public.audit_jobs_set_updated_at() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 5. Private storage bucket for screenshots (no storage policies created)
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('audit-screenshots', 'audit-screenshots', false)
on conflict (id) do update
  set public = false;

commit;
