-- ============================================================================
-- Hostel Ledger – Fresh Supabase Database Setup (Sync + Web Push Notifications)
-- Run this entire script in the Supabase SQL Editor on a fresh database.
--
-- Before running, replace YOUR_PROJECT_REF in the pg_cron section at the
-- bottom with your actual Supabase project reference ID.
-- ============================================================================

-- 1. Extensions
create extension if not exists pgcrypto;
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 2. Shared timestamp helper (server clock is always authoritative)
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- 3. Ledger tables
create table if not exists public.members (
  id text primary key,
  name text not null,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by text
);

drop trigger if exists trg_members_touch_updated_at on public.members;
create trigger trg_members_touch_updated_at
before insert or update on public.members
for each row execute function public.touch_updated_at();

create index if not exists idx_members_updated_at on public.members (updated_at asc);

create table if not exists public.entries (
  period text not null,
  date text not null,
  data jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (period, date)
);

create index if not exists idx_entries_updated_at on public.entries (updated_at asc);
create index if not exists idx_entries_date on public.entries (date);

-- Enable Supabase Realtime database change events for instant event-driven sync
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'members'
    ) then
      alter publication supabase_realtime add table public.members;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'entries'
    ) then
      alter publication supabase_realtime add table public.entries;
    end if;
  end if;
end $$;

-- 4. Conflict-safe batch save RPC (used by cloud.js)
create or replace function public.save_days(
  p_by text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  item jsonb;
  v_period text;
  v_date text;
  v_data jsonb;
  v_deleted boolean;
  v_base_ver integer;
  existing public.entries%rowtype;
  new_ver integer;
  results jsonb := '[]'::jsonb;
begin
  if auth.role() <> 'authenticated' then
    raise exception 'Authentication required';
  end if;

  for item in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    v_period := item->>'period';
    v_date := item->>'date';
    v_data := coalesce(item->'data', '{}'::jsonb);
    v_deleted := coalesce((item->>'deleted')::boolean, false);
    v_base_ver := nullif(item->>'base_version', '')::integer;

    select *
    into existing
    from public.entries
    where period = v_period and date = v_date
    for update;

    if not found then
      insert into public.entries (period, date, data, deleted, version, updated_at, updated_by)
      values (v_period, v_date, v_data, v_deleted, 1, now(), nullif(trim(coalesce(p_by, '')), ''))
      returning version into new_ver;

      results := results || jsonb_build_array(
        jsonb_build_object('ok', true, 'version', new_ver)
      );
    elsif (v_base_ver is not null and existing.version = v_base_ver)
       or (v_base_ver is null and existing.deleted = true) then
      update public.entries
      set data = v_data,
          deleted = v_deleted,
          version = existing.version + 1,
          updated_at = now(),
          updated_by = nullif(trim(coalesce(p_by, '')), '')
      where period = v_period and date = v_date
      returning version into new_ver;

      results := results || jsonb_build_array(
        jsonb_build_object('ok', true, 'version', new_ver)
      );
    else
      results := results || jsonb_build_array(
        jsonb_build_object('ok', false, 'row', to_jsonb(existing))
      );
    end if;
  end loop;

  return results;
end;
$$;

-- 5. Web Push subscriptions & server-only VAPID/cron configuration
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null default auth.uid(),
  p256dh text not null,
  auth text not null,
  device_name text not null default '',
  timezone text not null default 'UTC',
  notify_meal_reminder boolean not null default true,
  notify_sync_updates boolean not null default true,
  last_meal_reminder_date text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_push_subscriptions_touch_updated_at on public.push_subscriptions;
create trigger trg_push_subscriptions_touch_updated_at
before insert or update on public.push_subscriptions
for each row execute function public.touch_updated_at();

create index if not exists idx_push_subscriptions_user_id on public.push_subscriptions (user_id);

-- Private single-row config table (no client access; Edge Function reads/writes via service_role)
create table if not exists public.push_config (
  id text primary key default 'default',
  vapid_keys jsonb,
  cron_secret text not null default encode(gen_random_bytes(24), 'hex'),
  created_at timestamptz not null default now()
);

insert into public.push_config (id, vapid_keys)
values ('default', null)
on conflict (id) do nothing;

-- 6. Row Level Security (RLS)
alter table public.members enable row level security;
alter table public.entries enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.push_config enable row level security;

drop policy if exists "Authenticated members access" on public.members;
create policy "Authenticated members access"
  on public.members
  for all
  to authenticated
  using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

drop policy if exists "Authenticated entries access" on public.entries;
create policy "Authenticated entries access"
  on public.entries
  for all
  to authenticated
  using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

drop policy if exists "Users manage own push subscriptions" on public.push_subscriptions;
create policy "Users manage own push subscriptions"
  on public.push_subscriptions
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Intentionally NO client policies on public.push_config so only service_role can access it.

-- 7. Scheduled 11:00 PM meal reminder job (runs every 15 minutes across all saved device timezones)
-- IMPORTANT: Replace YOUR_PROJECT_REF below with your Supabase Project Reference ID
-- (e.g. https://abcdefghijklmno.supabase.co/functions/v1/push-notifications).
do $$
declare
  existing_job_id bigint;
begin
  select jobid into existing_job_id
  from cron.job
  where jobname = 'hostel-ledger-meal-reminder';

  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;
end $$;

select cron.schedule(
  'hostel-ledger-meal-reminder',
  '*/15 * * * *',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/push-notifications',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select cron_secret from public.push_config where id = 'default')
    ),
    body := '{"action":"cron-meal-reminder"}'::jsonb
  );
  $$
);
