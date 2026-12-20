-- Catatan pumping ASI (hasil perah kiri/kanan) dan target harian opsional.
--
-- Jalankan SETELAH sharing.sql (butuh is_child_member). Aman di-run ulang.
--
--   pumping_settings   target harian per anak (opsional, diisi manual)
--   pumping_logs       satu baris per sesi pumping

create table if not exists pumping_settings (
  child_id uuid primary key references children(id) on delete cascade,
  -- null = tanpa target: halaman cukup menampilkan total.
  target_ml numeric check (target_ml is null or (target_ml > 0 and target_ml <= 5000)),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null
);

create table if not exists pumping_logs (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references children(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  pumped_at timestamptz not null default now(),
  left_ml numeric not null default 0 check (left_ml >= 0 and left_ml < 1000),
  right_ml numeric not null default 0 check (right_ml >= 0 and right_ml < 1000),
  notes text check (notes is null or length(notes) <= 500),
  created_at timestamptz not null default now(),
  constraint pumping_logs_has_amount check (left_ml + right_ml > 0)
);

create index if not exists pumping_logs_child_time_idx on pumping_logs (child_id, pumped_at);

-- ---------------------------------------------------------------------------
-- Kondisi per sisi: kiri dan kanan masing-masing sebelum/sesudah DBF, dan
-- untuk sisi "sesudah" apakah bayi puas (true = hasil sisi itu jadi stok).

alter table pumping_logs add column if not exists left_timing text;
alter table pumping_logs add column if not exists right_timing text;
alter table pumping_logs add column if not exists left_satisfied boolean;
alter table pumping_logs add column if not exists right_satisfied boolean;

-- Versi pertama menyimpan satu kondisi untuk kedua sisi (timing,
-- baby_satisfied): salin ke kedua sisi, lalu buang kolom lamanya.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'pumping_logs' and column_name = 'timing') then
    update pumping_logs
    set left_timing = coalesce(left_timing, timing),
        right_timing = coalesce(right_timing, timing),
        left_satisfied = case when timing = 'after_dbf' then baby_satisfied end,
        right_satisfied = case when timing = 'after_dbf' then baby_satisfied end
    where left_timing is null or right_timing is null;
    alter table pumping_logs drop constraint if exists pumping_logs_satisfied;
    alter table pumping_logs drop column timing;
    alter table pumping_logs drop column if exists baby_satisfied;
  end if;
end $$;

update pumping_logs set left_timing = 'before_dbf' where left_timing is null;
update pumping_logs set right_timing = 'before_dbf' where right_timing is null;
alter table pumping_logs alter column left_timing set default 'before_dbf';
alter table pumping_logs alter column left_timing set not null;
alter table pumping_logs alter column right_timing set default 'before_dbf';
alter table pumping_logs alter column right_timing set not null;

alter table pumping_logs drop constraint if exists pumping_logs_left_timing;
alter table pumping_logs add constraint pumping_logs_left_timing check (left_timing in ('before_dbf', 'after_dbf'));
alter table pumping_logs drop constraint if exists pumping_logs_right_timing;
alter table pumping_logs add constraint pumping_logs_right_timing check (right_timing in ('before_dbf', 'after_dbf'));
alter table pumping_logs drop constraint if exists pumping_logs_left_satisfied;
alter table pumping_logs add constraint pumping_logs_left_satisfied check (left_timing = 'after_dbf' or left_satisfied is null);
alter table pumping_logs drop constraint if exists pumping_logs_right_satisfied;
alter table pumping_logs add constraint pumping_logs_right_satisfied check (right_timing = 'after_dbf' or right_satisfied is null);

-- ---------------------------------------------------------------------------
-- RLS: semua anggota anak (ibu, ayah, ...) bisa lihat dan mencatat.

alter table pumping_settings enable row level security;
alter table pumping_logs enable row level security;

drop policy if exists "pumping_settings_all" on pumping_settings;
create policy "pumping_settings_all" on pumping_settings
  for all using (public.is_child_member(child_id)) with check (public.is_child_member(child_id));

drop policy if exists "pumping_logs_select" on pumping_logs;
create policy "pumping_logs_select" on pumping_logs
  for select using (public.is_child_member(child_id));

-- Waktu sesi: paling jauh 30 hari ke belakang, tidak di masa depan
-- (toleransi 10 menit untuk jam HP yang sedikit maju).
drop policy if exists "pumping_logs_insert" on pumping_logs;
create policy "pumping_logs_insert" on pumping_logs
  for insert with check (
    auth.uid() = user_id
    and public.is_child_member(child_id)
    and pumped_at <= now() + interval '10 minutes'
    and pumped_at >= now() - interval '31 days'
  );

drop policy if exists "pumping_logs_update" on pumping_logs;
create policy "pumping_logs_update" on pumping_logs
  for update using (public.is_child_member(child_id))
  with check (
    public.is_child_member(child_id)
    and pumped_at <= now() + interval '10 minutes'
    and pumped_at >= now() - interval '31 days'
  );

drop policy if exists "pumping_logs_delete" on pumping_logs;
create policy "pumping_logs_delete" on pumping_logs
  for delete using (public.is_child_member(child_id));
