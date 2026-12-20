-- Jadwal minum susu (botol / DBF), catatan harian, dan antrian notifikasi.
--
-- Jalankan SETELAH sharing.sql (butuh is_child_member). Aman di-run ulang.
-- Penjadwalan cron ada di cron.sql.
--
-- Alur:
--   feeding_plans        config per anak: daftar jam tetap + tipe + target cc,
--                        dan pengaturan pengingat.
--   feeding_slots        jadwal per hari, di-generate dari plan
--                        (feeding_generate_all tiap jam, feeding_sync_today dari app).
--   feeding_logs         yang benar-benar diminum; slot_id null = di luar jadwal.
--   notification_queue   apa yang harus dikirim & kapan (send_at). Cron per
--                        menit hanya bertanya "ada yang send_at <= now()?".
--   push_subscriptions   perangkat (browser/HP) yang mengizinkan notifikasi.

create table if not exists feeding_plans (
  child_id uuid primary key references children(id) on delete cascade,
  timezone text not null default 'Asia/Jakarta',
  -- [{ "time": "06:00", "kind": "bottle" | "dbf", "target_ml": 120 }]
  slots jsonb not null default '[]'::jsonb check (jsonb_typeof(slots) = 'array'),
  reminders_enabled boolean not null default true,
  remind_before_min integer not null default 0 check (remind_before_min between 0 and 120),
  repeat_every_min integer not null default 0 check (repeat_every_min between 0 and 120),
  max_repeats integer not null default 0 check (max_repeats between 0 and 10),
  summary_enabled boolean not null default true,
  summary_time time not null default '21:00',
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null
);

create table if not exists feeding_slots (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references children(id) on delete cascade,
  day date not null,
  slot_time time not null,
  scheduled_at timestamptz not null,
  kind text not null check (kind in ('bottle', 'dbf')),
  target_ml numeric check (target_ml is null or (target_ml > 0 and target_ml < 1000)),
  created_at timestamptz not null default now(),
  unique (child_id, day, slot_time)
);

create table if not exists feeding_logs (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references children(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  slot_id uuid references feeding_slots(id) on delete set null,
  day date not null,
  fed_at timestamptz not null default now(),
  kind text not null check (kind in ('bottle', 'dbf')),
  amount_ml numeric,
  notes text,
  created_at timestamptz not null default now(),
  -- Botol wajib ada cc; DBF cukup dihitung berapa kali.
  constraint feeding_logs_amount check (
    (kind = 'bottle' and amount_ml > 0 and amount_ml < 1000) or (kind = 'dbf' and amount_ml is null)
  )
);

create index if not exists feeding_logs_child_day_idx on feeding_logs (child_id, day);
create index if not exists feeding_logs_slot_idx on feeding_logs (slot_id);

create table if not exists notification_queue (
  id bigint generated always as identity primary key,
  child_id uuid not null references children(id) on delete cascade,
  kind text not null check (kind in ('reminder', 'summary')),
  slot_id uuid references feeding_slots(id) on delete cascade,
  day date not null,
  send_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'done', 'cancelled')),
  sent_count integer not null default 0,
  claimed_at timestamptz,
  last_sent_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists notification_queue_reminder_uq on notification_queue (slot_id) where kind = 'reminder';
create unique index if not exists notification_queue_summary_uq on notification_queue (child_id, day) where kind = 'summary';
create index if not exists notification_queue_due_idx on notification_queue (send_at) where status = 'pending';

create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_idx on push_subscriptions (user_id);

-- ---------------------------------------------------------------------------
-- RLS

alter table feeding_plans enable row level security;
alter table feeding_slots enable row level security;
alter table feeding_logs enable row level security;
alter table notification_queue enable row level security; -- server only: no policies
alter table push_subscriptions enable row level security;

drop policy if exists "feeding_plans_all" on feeding_plans;
create policy "feeding_plans_all" on feeding_plans
  for all using (public.is_child_member(child_id)) with check (public.is_child_member(child_id));

-- Slots are written only by the generator functions below.
drop policy if exists "feeding_slots_select" on feeding_slots;
create policy "feeding_slots_select" on feeding_slots
  for select using (public.is_child_member(child_id));

drop policy if exists "feeding_logs_select" on feeding_logs;
create policy "feeding_logs_select" on feeding_logs
  for select using (public.is_child_member(child_id));

drop policy if exists "feeding_logs_insert" on feeding_logs;
create policy "feeding_logs_insert" on feeding_logs
  for insert with check (
    auth.uid() = user_id
    and public.is_child_member(child_id)
    and (slot_id is null or exists (select 1 from feeding_slots s where s.id = slot_id and s.child_id = feeding_logs.child_id))
  );

drop policy if exists "feeding_logs_update" on feeding_logs;
create policy "feeding_logs_update" on feeding_logs
  for update using (public.is_child_member(child_id)) with check (public.is_child_member(child_id));

drop policy if exists "feeding_logs_delete" on feeding_logs;
create policy "feeding_logs_delete" on feeding_logs
  for delete using (public.is_child_member(child_id));

drop policy if exists "push_subscriptions_select" on push_subscriptions;
create policy "push_subscriptions_select" on push_subscriptions
  for select using (auth.uid() = user_id);

drop policy if exists "push_subscriptions_delete" on push_subscriptions;
create policy "push_subscriptions_delete" on push_subscriptions
  for delete using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Push subscriptions: one row per device endpoint. Saving re-assigns the
-- endpoint to whoever is logged in now (same phone, different account).

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  insert into push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, p_user_agent)
  on conflict (endpoint) do update
    set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, last_seen_at = now();
end;
$$;

create or replace function public.delete_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

revoke execute on function public.save_push_subscription(text, text, text, text) from public, anon;
revoke execute on function public.delete_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
grant execute on function public.delete_push_subscription(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Generator: plan → slots + queue for one child and one (local) day.
-- The plan rules the whole day, earlier hours included: a plan saved at noon
-- rewrites this morning's unlogged slots too. Slots that already have a log
-- are history and stay (only their target follows the plan, if the kind still
-- matches). Reminders are only queued for slots still ahead.

create or replace function public._feeding_generate_day(p_child uuid, p_day date)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_plan feeding_plans;
  v_slot jsonb;
  v_time time;
  v_at timestamptz;
begin
  select * into v_plan from feeding_plans where child_id = p_child;
  if not found then
    return;
  end if;

  -- Unlogged slots that are no longer in the plan (any time of the day).
  delete from feeding_slots fs
  where fs.child_id = p_child and fs.day = p_day
    and not exists (select 1 from feeding_logs l where l.slot_id = fs.id)
    and fs.slot_time not in (select (e ->> 'time')::time from jsonb_array_elements(v_plan.slots) e);

  for v_slot in select * from jsonb_array_elements(v_plan.slots) loop
    v_time := (v_slot ->> 'time')::time;
    v_at := (p_day + v_time) at time zone v_plan.timezone;
    insert into feeding_slots (child_id, day, slot_time, scheduled_at, kind, target_ml)
    values (
      p_child, p_day, v_time, v_at, v_slot ->> 'kind',
      case when v_slot ->> 'kind' = 'bottle' then nullif(v_slot ->> 'target_ml', '')::numeric end
    )
    -- Unlogged: follow the plan fully. Logged: keep the kind that was
    -- recorded, but let a new target apply (so "kurang" is recomputed).
    on conflict (child_id, day, slot_time) do update
      set kind = excluded.kind, target_ml = excluded.target_ml, scheduled_at = excluded.scheduled_at
      where not exists (select 1 from feeding_logs l where l.slot_id = feeding_slots.id)
         or feeding_slots.kind = excluded.kind;
  end loop;

  -- Reminders: one queue row per future, unlogged slot. A reminder that was
  -- already sent keeps its own rhythm (repeat / done).
  if v_plan.reminders_enabled then
    insert into notification_queue (child_id, kind, slot_id, day, send_at)
    select p_child, 'reminder', fs.id, p_day, fs.scheduled_at - make_interval(mins => v_plan.remind_before_min)
    from feeding_slots fs
    where fs.child_id = p_child and fs.day = p_day and fs.scheduled_at > now()
      and not exists (select 1 from feeding_logs l where l.slot_id = fs.id)
    on conflict (slot_id) where kind = 'reminder' do update
      set send_at = excluded.send_at, status = 'pending'
      where notification_queue.sent_count = 0 and notification_queue.status in ('pending', 'cancelled');
  else
    update notification_queue set status = 'cancelled'
    where child_id = p_child and day = p_day and kind = 'reminder' and status = 'pending';
  end if;

  -- End-of-day summary.
  v_at := (p_day + v_plan.summary_time) at time zone v_plan.timezone;
  if v_plan.summary_enabled and v_at > now() then
    insert into notification_queue (child_id, kind, day, send_at)
    values (p_child, 'summary', p_day, v_at)
    on conflict (child_id, day) where kind = 'summary' do update
      set send_at = excluded.send_at, status = 'pending'
      where notification_queue.status in ('pending', 'cancelled');
  elsif not v_plan.summary_enabled then
    update notification_queue set status = 'cancelled'
    where child_id = p_child and day = p_day and kind = 'summary' and status = 'pending';
  end if;
end;
$$;

-- Called by the app after saving a plan, and when opening the feeding page.
create or replace function public.feeding_sync_today(p_child uuid)
returns date language plpgsql security definer set search_path = public as $$
declare
  v_tz text;
  v_day date;
begin
  if not public.is_child_member(p_child) then
    raise exception 'not a member of this child';
  end if;
  select timezone into v_tz from feeding_plans where child_id = p_child;
  if v_tz is null then
    return null;
  end if;
  v_day := (now() at time zone v_tz)::date;
  perform public._feeding_generate_day(p_child, v_day);
  perform public._feeding_generate_day(p_child, v_day + 1);
  return v_day;
end;
$$;

-- Cron (hourly): today and tomorrow for every plan, so a 00:00 slot is ready
-- before midnight. Idempotent.
create or replace function public.feeding_generate_all()
returns void language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_day date;
begin
  for r in select child_id, timezone from feeding_plans loop
    v_day := (now() at time zone r.timezone)::date;
    perform public._feeding_generate_day(r.child_id, v_day);
    perform public._feeding_generate_day(r.child_id, v_day + 1);
  end loop;
end;
$$;

-- Logging a slot stops its reminder.
create or replace function public.feeding_logs_stop_reminder()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.slot_id is not null then
    update notification_queue set status = 'done'
    where slot_id = new.slot_id and kind = 'reminder' and status in ('pending', 'sending');
  end if;
  return new;
end;
$$;

drop trigger if exists feeding_logs_stop_reminder on feeding_logs;
create trigger feeding_logs_stop_reminder after insert on feeding_logs
  for each row execute function public.feeding_logs_stop_reminder();

-- ---------------------------------------------------------------------------
-- Day totals (used by the summary notification).

create or replace function public.feeding_day_totals(p_child uuid, p_day date)
returns table (target_ml numeric, consumed_ml numeric, bottle_count integer, dbf_count integer, dbf_planned integer)
language sql stable security definer set search_path = public as $$
  select
    coalesce((select sum(s.target_ml) from feeding_slots s where s.child_id = p_child and s.day = p_day and s.kind = 'bottle'), 0),
    coalesce((select sum(l.amount_ml) from feeding_logs l where l.child_id = p_child and l.day = p_day and l.kind = 'bottle'), 0),
    (select count(*)::int from feeding_logs l where l.child_id = p_child and l.day = p_day and l.kind = 'bottle'),
    (select count(*)::int from feeding_logs l where l.child_id = p_child and l.day = p_day and l.kind = 'dbf'),
    (select count(*)::int from feeding_slots s where s.child_id = p_child and s.day = p_day and s.kind = 'dbf');
$$;

-- ---------------------------------------------------------------------------
-- Sending side (service role only: the send-push Edge Function).

-- Claim what is due and compose the message text for each row.
-- Return type grew (slot_id, slot_kind, target_ml for the notification's
-- action buttons); Postgres can't change that in place.
drop function if exists public.feeding_claim_due(integer);
create or replace function public.feeding_claim_due(p_limit integer default 100)
returns table (id bigint, child_id uuid, title text, body text, url text, tag text,
               slot_id uuid, slot_kind text, target_ml numeric)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  -- A run that died mid-send: let it be retried.
  update notification_queue set status = 'pending'
  where status = 'sending' and claimed_at < now() - interval '5 minutes';

  return query
  with due as (
    select q.id from notification_queue q
    where q.status = 'pending' and q.send_at <= now()
    order by q.send_at
    limit p_limit
    for update skip locked
  ),
  claimed as (
    update notification_queue q set status = 'sending', claimed_at = now()
    from due where q.id = due.id
    returning q.*
  )
  select
    c.id,
    c.child_id,
    case c.kind
      when 'reminder' then '🍼 Waktunya minum · ' || coalesce(ch.name, 'si kecil')
      else '📊 Ringkasan minum · ' || coalesce(ch.name, 'si kecil')
    end,
    case c.kind
      when 'reminder' then
        case when c.sent_count > 0 then 'Belum dicatat · ' else '' end
        || 'Jam ' || to_char(fs.slot_time, 'HH24:MI') || ' · '
        || case fs.kind when 'bottle' then 'Botol ' || trim(to_char(fs.target_ml, 'FM9999')) || ' cc' else 'DBF' end
      else
        (select
           case when t.target_ml > 0 or t.bottle_count > 0 then
             '🍼 ' || t.bottle_count || '× botol · ' || trim(to_char(t.consumed_ml, 'FM99990')) || ' cc'
             || case when t.target_ml > 0 then ' / ' || trim(to_char(t.target_ml, 'FM99990')) || ' cc' else '' end
             || case
                  when t.target_ml > t.consumed_ml then ' (kurang ' || trim(to_char(t.target_ml - t.consumed_ml, 'FM99990')) || ' cc)'
                  when t.target_ml > 0 then ' ✓'
                  else ''
                end
           else '' end
           || case when (t.target_ml > 0 or t.bottle_count > 0) and (t.dbf_planned > 0 or t.dbf_count > 0) then ' · ' else '' end
           || case when t.dbf_planned > 0 or t.dbf_count > 0 then
                '🤱 ' || t.dbf_count || '× DBF' || case when t.dbf_planned > 0 then ' / ' || t.dbf_planned || '×' else '' end
              else '' end
         from public.feeding_day_totals(c.child_id, c.day) t)
    end,
    'menyusu.html?child=' || c.child_id || '&day=' || c.day,
    case c.kind when 'reminder' then 'feeding-' || c.slot_id else 'summary-' || c.child_id || '-' || c.day end,
    case c.kind when 'reminder' then fs.id end,
    case c.kind when 'reminder' then fs.kind end,
    case c.kind when 'reminder' then fs.target_ml end
  from claimed c
  join children ch on ch.id = c.child_id
  left join feeding_slots fs on fs.id = c.slot_id;
end;
$$;

-- Devices of every member of the child who has notify on.
-- user_id: each device gets its own signed token for the "done" button.
drop function if exists public.feeding_push_targets(uuid);
create or replace function public.feeding_push_targets(p_child uuid)
returns table (endpoint text, p256dh text, auth text, user_id uuid)
language sql stable security definer set search_path = public as $$
  select p.endpoint, p.p256dh, p.auth, p.user_id
  from child_members m join push_subscriptions p on p.user_id = m.user_id
  where m.child_id = p_child and m.notify;
$$;

-- After sending: summaries are done; reminders repeat while the slot is
-- still unlogged, every repeat_every_min, up to max_repeats extra times.
create or replace function public.feeding_finish(p_ids bigint[])
returns void language plpgsql security definer set search_path = public as $$
begin
  update notification_queue q
  set sent_count = q.sent_count + 1,
      last_sent_at = now(),
      status = case
        when q.kind = 'reminder'
             and p.repeat_every_min > 0
             and q.sent_count + 1 <= p.max_repeats
             and p.reminders_enabled
             and not exists (select 1 from feeding_logs l where l.slot_id = q.slot_id)
          then 'pending'
        else 'done'
      end,
      send_at = case
        when q.kind = 'reminder' and p.repeat_every_min > 0
          then now() + make_interval(mins => p.repeat_every_min)
        else q.send_at
      end
  from feeding_plans p
  where q.id = any (p_ids) and p.child_id = q.child_id and q.status = 'sending';

  -- Child without a plan any more: just close it.
  update notification_queue set status = 'done', sent_count = sent_count + 1, last_sent_at = now()
  where id = any (p_ids) and status = 'sending';
end;
$$;

revoke execute on function public._feeding_generate_day(uuid, date) from public, anon, authenticated;
revoke execute on function public.feeding_generate_all() from public, anon, authenticated;
-- "✓ Habis" button on a reminder: log the slot as planned (bottle = target cc,
-- DBF = once) for the member who tapped it. Called by the send-push Edge
-- Function after it has checked the signed token. Tapping twice, or on two
-- phones, logs it only once.
create or replace function public.feeding_log_from_push(p_slot uuid, p_user uuid)
returns table (status text, child_id uuid, day date, slot_time time, kind text, amount_ml numeric, child_name text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  s feeding_slots%rowtype;
  v_status text;
begin
  select * into s from feeding_slots where id = p_slot;
  if not found then
    return query select 'missing'::text, null::uuid, null::date, null::time, null::text, null::numeric, null::text;
    return;
  end if;

  if not exists (select 1 from child_members m where m.child_id = s.child_id and m.user_id = p_user) then
    v_status := 'forbidden';
  elsif s.kind = 'bottle' and s.target_ml is null then
    v_status := 'needs_amount';
  else
    perform pg_advisory_xact_lock(hashtext('feeding-slot:' || p_slot::text));
    if exists (select 1 from feeding_logs l where l.slot_id = p_slot) then
      v_status := 'already';
    else
      insert into feeding_logs (child_id, user_id, slot_id, day, fed_at, kind, amount_ml)
      values (s.child_id, p_user, s.id, s.day, now(), s.kind, case when s.kind = 'bottle' then s.target_ml end);
      v_status := 'logged';
    end if;
  end if;

  return query
  select v_status, s.child_id, s.day, s.slot_time, s.kind,
         case when s.kind = 'bottle' then s.target_ml end,
         (select ch.name from children ch where ch.id = s.child_id);
end;
$$;

revoke execute on function public.feeding_log_from_push(uuid, uuid) from public, anon, authenticated;
grant execute on function public.feeding_log_from_push(uuid, uuid) to service_role;

revoke execute on function public.feeding_claim_due(integer) from public, anon, authenticated;
revoke execute on function public.feeding_push_targets(uuid) from public, anon, authenticated;
revoke execute on function public.feeding_finish(bigint[]) from public, anon, authenticated;
revoke execute on function public.feeding_day_totals(uuid, date) from public, anon, authenticated;
grant execute on function public._feeding_generate_day(uuid, date) to service_role;
grant execute on function public.feeding_generate_all() to service_role;
grant execute on function public.feeding_claim_due(integer) to service_role;
grant execute on function public.feeding_push_targets(uuid) to service_role;
grant execute on function public.feeding_finish(bigint[]) to service_role;
grant execute on function public.feeding_day_totals(uuid, date) to service_role;

revoke execute on function public.feeding_sync_today(uuid) from public, anon;
grant execute on function public.feeding_sync_today(uuid) to authenticated;
