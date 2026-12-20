-- Run this in the Supabase SQL editor (Project → SQL Editor → New query).
-- Safe to re-run: tables use `if not exists`, policies are dropped and
-- recreated so tweaking this script and running it again won't error out.

create extension if not exists pgcrypto;

-- Renames the table in place if it was already created as `profiles` by an
-- earlier run of this script; no-op otherwise.
alter table if exists profiles rename to profile_baby;

create table if not exists profile_baby (
  user_id uuid primary key references auth.users(id) on delete cascade,
  hpht date not null,
  baby_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists measurements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) default auth.uid(),
  gestational_week integer not null,
  measurement_date date not null,
  fetal_sex text default 'unknown',
  weight_grams numeric,
  head_circumference_mm numeric,
  abdominal_circumference_mm numeric,
  femur_length_mm numeric,
  notes text,
  created_at timestamptz not null default now()
);

alter table profile_baby enable row level security;
alter table measurements enable row level security;

drop policy if exists "profiles_select_own" on profile_baby;
drop policy if exists "profile_baby_select_own" on profile_baby;
create policy "profile_baby_select_own" on profile_baby
  for select using (auth.uid() = user_id);

drop policy if exists "profiles_insert_own" on profile_baby;
drop policy if exists "profile_baby_insert_own" on profile_baby;
create policy "profile_baby_insert_own" on profile_baby
  for insert with check (auth.uid() = user_id);

drop policy if exists "profiles_update_own" on profile_baby;
drop policy if exists "profile_baby_update_own" on profile_baby;
create policy "profile_baby_update_own" on profile_baby
  for update using (auth.uid() = user_id);

drop policy if exists "measurements_select_own" on measurements;
create policy "measurements_select_own" on measurements
  for select using (auth.uid() = user_id);

drop policy if exists "measurements_insert_own" on measurements;
create policy "measurements_insert_own" on measurements
  for insert with check (auth.uid() = user_id);

drop policy if exists "measurements_update_own" on measurements;
create policy "measurements_update_own" on measurements
  for update using (auth.uid() = user_id);

drop policy if exists "measurements_delete_own" on measurements;
create policy "measurements_delete_own" on measurements
  for delete using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Children (multi-child) and growth measurements 0–5 years.
--
-- `children` replaces `profile_baby`: one row per child, pregnancy or born.
-- `profile_baby` is left in place untouched as a legacy backup; nothing reads
-- it any more once the migration below has run.

create table if not exists children (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text,
  status text not null default 'pregnancy' check (status in ('pregnancy', 'born')),
  sex text check (sex in ('male', 'female')),
  hpht date,
  birth_date date,
  gestational_weeks_at_birth integer check (gestational_weeks_at_birth between 22 and 44),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint children_born_needs_birth check (status <> 'born' or (birth_date is not null and sex is not null)),
  constraint children_pregnancy_needs_hpht check (status <> 'pregnancy' or hpht is not null)
);

create index if not exists children_user_idx on children (user_id);

create table if not exists child_measurements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  child_id uuid not null references children(id) on delete cascade,
  measurement_date date not null,
  weight_kg numeric check (weight_kg > 0 and weight_kg < 60),
  length_cm numeric check (length_cm > 20 and length_cm < 150),
  length_position text check (length_position in ('recumbent', 'standing')),
  head_circumference_cm numeric check (head_circumference_cm > 20 and head_circumference_cm < 70),
  place text check (place in ('posyandu', 'dokter', 'rumah', 'lainnya')),
  notes text,
  created_at timestamptz not null default now(),
  constraint child_measurements_has_value check (
    weight_kg is not null or length_cm is not null or head_circumference_cm is not null
  )
);

create index if not exists child_measurements_child_idx on child_measurements (child_id, measurement_date);

-- USG history belongs to a child too.
alter table measurements add column if not exists child_id uuid references children(id) on delete cascade;

-- Migration from the single-baby model: one pregnancy child per legacy profile,
-- for users who have no children yet, then attach their USG rows to it.
insert into children (user_id, name, status, hpht, sex)
select
  p.user_id,
  p.baby_name,
  'pregnancy',
  p.hpht,
  (
    select m.fetal_sex from measurements m
    where m.user_id = p.user_id and m.fetal_sex in ('male', 'female')
    order by m.measurement_date desc limit 1
  )
from profile_baby p
where not exists (select 1 from children c where c.user_id = p.user_id);

update measurements m
set child_id = (
  select c.id from children c where c.user_id = m.user_id order by c.created_at limit 1
)
where m.child_id is null;

alter table children enable row level security;
alter table child_measurements enable row level security;

drop policy if exists "children_select_own" on children;
create policy "children_select_own" on children
  for select using (auth.uid() = user_id);

drop policy if exists "children_insert_own" on children;
create policy "children_insert_own" on children
  for insert with check (auth.uid() = user_id);

drop policy if exists "children_update_own" on children;
create policy "children_update_own" on children
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "children_delete_own" on children;
create policy "children_delete_own" on children
  for delete using (auth.uid() = user_id);

-- A measurement must belong to the caller AND point at one of the caller's children.
drop policy if exists "child_measurements_select_own" on child_measurements;
create policy "child_measurements_select_own" on child_measurements
  for select using (auth.uid() = user_id);

drop policy if exists "child_measurements_insert_own" on child_measurements;
create policy "child_measurements_insert_own" on child_measurements
  for insert with check (
    auth.uid() = user_id
    and exists (select 1 from children c where c.id = child_measurements.child_id and c.user_id = auth.uid())
  );

drop policy if exists "child_measurements_update_own" on child_measurements;
create policy "child_measurements_update_own" on child_measurements
  for update using (auth.uid() = user_id) with check (
    auth.uid() = user_id
    and exists (select 1 from children c where c.id = child_measurements.child_id and c.user_id = auth.uid())
  );

drop policy if exists "child_measurements_delete_own" on child_measurements;
create policy "child_measurements_delete_own" on child_measurements
  for delete using (auth.uid() = user_id);

-- Re-created here (after `children` exists) so a USG row can only be attached
-- to one of the caller's own children.
drop policy if exists "measurements_insert_own" on measurements;
create policy "measurements_insert_own" on measurements
  for insert with check (
    auth.uid() = user_id
    and (measurements.child_id is null or exists (select 1 from children c where c.id = measurements.child_id and c.user_id = auth.uid()))
  );

-- Same rule on update: "Gabungkan data kehamilan" moves USG rows by changing
-- child_id, and it must only ever point them at one of the caller's children.
drop policy if exists "measurements_update_own" on measurements;
create policy "measurements_update_own" on measurements
  for update using (auth.uid() = user_id) with check (
    auth.uid() = user_id
    and (measurements.child_id is null or exists (select 1 from children c where c.id = measurements.child_id and c.user_id = auth.uid()))
  );
