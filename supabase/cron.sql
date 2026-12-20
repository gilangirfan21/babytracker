-- Cron untuk pengingat minum susu. Jalankan TERAKHIR, setelah feeding.sql
-- dan setelah Edge Function `send-push` di-deploy.
--
-- Sebelum menjalankan, ganti dua nilai di bagian "1. Secrets":
--   <PROJECT_REF>    dari URL project: https://<PROJECT_REF>.supabase.co
--   <CRON_SECRET>    string acak yang SAMA dengan secret CRON_SECRET di Edge Function
--
-- Aman di-run ulang: secret di-update, job dengan nama sama di-replace.

-- 0. Extensions (bisa juga lewat Dashboard → Integrations → Cron / pg_net).
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- 1. Secrets, disimpan di Supabase Vault (terenkripsi, tidak ikut ke git).
do $$
declare
  v_url text := 'https://<PROJECT_REF>.supabase.co/functions/v1/send-push';
  v_secret text := '<CRON_SECRET>';
  v_id uuid;
begin
  -- Placeholders still in place (works even after a find-and-replace-all).
  if position('<' in v_url) > 0 or position('<' in v_secret) > 0 then
    raise exception 'Ganti <PROJECT_REF> dan <CRON_SECRET> dulu di cron.sql';
  end if;

  select id into v_id from vault.secrets where name = 'feeding_push_url';
  if v_id is null then
    perform vault.create_secret(v_url, 'feeding_push_url');
  else
    perform vault.update_secret(v_id, v_url);
  end if;

  select id into v_id from vault.secrets where name = 'feeding_cron_secret';
  if v_id is null then
    perform vault.create_secret(v_secret, 'feeding_cron_secret');
  else
    perform vault.update_secret(v_id, v_secret);
  end if;
end;
$$;

-- 2. Tick: hanya memanggil Edge Function kalau memang ada notif jatuh tempo,
--    jadi 1.440 tick sehari hampir semuanya berhenti di query murah ini.
create or replace function public.feeding_tick()
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from notification_queue
    where (status = 'pending' and send_at <= now())
       or (status = 'sending' and claimed_at < now() - interval '5 minutes')
  ) then
    return;
  end if;

  perform net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'feeding_push_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'feeding_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  );
end;
$$;

revoke execute on function public.feeding_tick() from public, anon, authenticated;

-- 3. Jobs (pg_cron memakai UTC; jadwal di bawah tidak bergantung zona waktu).
select cron.schedule('feeding-tick', '* * * * *', $$select public.feeding_tick()$$);
select cron.schedule('feeding-generate', '5 * * * *', $$select public.feeding_generate_all()$$);

-- Bersih-bersih antrian lama tiap hari 03:00 UTC (10:00 WIB).
select cron.schedule(
  'feeding-cleanup',
  '0 3 * * *',
  $$delete from public.notification_queue where status in ('done', 'cancelled') and send_at < now() - interval '14 days'$$
);

-- Cek:
--   select jobname, schedule, active from cron.job;
--   select * from cron.job_run_details order by start_time desc limit 20;
--   select * from net._http_response order by created desc limit 20;
