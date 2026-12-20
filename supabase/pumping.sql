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
  -- Sebelum atau sesudah DBF (menyusu langsung).
  timing text not null check (timing in ('before_dbf', 'after_dbf')),
  -- Hanya untuk sesudah DBF: bayi sudah puas? true = hasil ini kelebihan/stok.
  baby_satisfied boolean,
  notes text check (notes is null or length(notes) <= 500),
  created_at timestamptz not null default now(),
  constraint pumping_logs_has_amount check (left_ml + right_ml > 0),
  constraint pumping_logs_satisfied check (timing = 'after_dbf' or baby_satisfied is null)
);

create index if not exists pumping_logs_child_time_idx on pumping_logs (child_id, pumped_at);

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
