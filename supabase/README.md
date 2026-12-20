# Setup Supabase

Semua script aman di-run ulang. Jalankan **berurutan** di Supabase → SQL Editor.

| # | File | Isi |
|---|------|-----|
| 1 | `schema.sql` | Tabel dasar: anak, USG, pertumbuhan |
| 2 | `sharing.sql` | Berbagi anak antar akun (undang via email) + RLS berbasis anggota |
| 3 | `feeding.sql` | Jadwal minum, catatan, antrian notifikasi, langganan push |
| 4 | `cron.sql` | Job pg_cron (jalankan setelah Edge Function `send-push` aktif) |

## Pengingat minum (Web Push)

```
pg_cron tiap menit → feeding_tick()            (cek murah: ada notif jatuh tempo?)
                     └→ pg_net POST ke Edge Function send-push
                          → feeding_claim_due()   ambil notif + teks
                          → Web Push ke perangkat anggota yang notify = on
                          → feeding_finish()      selesai / ulangi tiap N menit
pg_cron tiap jam   → feeding_generate_all()    buat slot hari ini & besok dari plan
```

### 1. VAPID key (sekali saja)

```
npx web-push generate-vapid-keys
```

Hasilnya `Public Key` dan `Private Key`. `npx` mengunduh paket sementara, tidak memasang apa pun secara global.

### 2. Edge Function `send-push`

Lewat Dashboard (tanpa perlu instal CLI):

1. **Edge Functions → Deploy a new function → Via Editor**, beri nama `send-push`, tempel isi `functions/send-push/index.ts`, lalu Deploy.
2. Di pengaturan function, **matikan "Verify JWT"**. Autentikasinya pakai header `x-cron-secret`.
3. **Edge Functions → Secrets**, tambahkan:
   - `VAPID_PUBLIC_KEY`: public key dari langkah 1
   - `VAPID_PRIVATE_KEY`: private key dari langkah 1
   - `VAPID_SUBJECT`: `mailto:email-kamu@contoh.com`
   - `CRON_SECRET`: string acak panjang (mis. hasil `npx uuid` atau password generator)

Atau lewat CLI: `npx supabase login`, `npx supabase link --project-ref <ref>`,
`npx supabase secrets set VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... VAPID_SUBJECT=mailto:... CRON_SECRET=...`,
lalu `npx supabase functions deploy send-push --no-verify-jwt`.

### 3. Cron

Buka `cron.sql`, ganti `<PROJECT_REF>` dan `<CRON_SECRET>` (sama dengan secret di atas), lalu jalankan.
Kalau extension belum aktif, aktifkan dulu **pg_cron** dan **pg_net** di Dashboard → Database → Extensions.

### 4. Frontend

- Lokal: tambahkan `VITE_VAPID_PUBLIC_KEY=<public key>` ke `.env`.
- GitHub: Settings → Secrets and variables → Actions → New secret `VITE_VAPID_PUBLIC_KEY`.

### Cek kalau notif tidak datang

```sql
select jobname, schedule, active from cron.job;
select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;
select status_code, content, created from net._http_response order by created desc limit 10;
select kind, status, send_at, sent_count from notification_queue order by send_at desc limit 20;
select user_id, left(endpoint, 60), last_seen_at from push_subscriptions;
```

Log Edge Function ada di Dashboard → Edge Functions → send-push → Logs.

## Catatan

- **Auth → Email → Confirm email** sebaiknya tetap aktif: undangan hanya diterima oleh akun yang emailnya sudah terkonfirmasi.
- iPhone/iPad hanya menerima push kalau aplikasi sudah di-*Add to Home Screen* (iOS 16.4+).
- `profiles_baby` di DB tidak dipakai kode mana pun (sisa lama).
