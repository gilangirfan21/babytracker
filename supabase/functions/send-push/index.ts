// Supabase Edge Function: kirim Web Push untuk notifikasi minum susu yang jatuh tempo.
//
// Dipanggil oleh cron (public.feeding_tick) dengan header x-cron-secret.
// Deploy tanpa verifikasi JWT, karena autentikasinya pakai secret itu:
//   supabase functions deploy send-push --no-verify-jwt
//
// Secrets (supabase secrets set ...):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mis. mailto:kamu@contoh.com), CRON_SECRET
// SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY sudah disediakan otomatis.
//
// Semua logika jadwal ada di database; fungsi ini hanya:
//   1. feeding_claim_due()      ambil notif jatuh tempo + teksnya
//   2. feeding_push_targets()   perangkat penerima per anak
//   3. kirim, hapus langganan yang sudah mati (404/410)
//   4. feeding_finish()         tandai selesai / jadwalkan pengulangan

import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

type Due = { id: number; child_id: string; title: string; body: string; url: string; tag: string };
type Target = { endpoint: string; p256dh: string; auth: string };

const env = (name: string): string => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing env ${name}`);
  return value;
};

// Set up lazily inside the handler: a missing or malformed secret then comes
// back as a readable error instead of crashing the worker at boot.
// deno-lint-ignore no-explicit-any
let db: any = null;

function init() {
  if (db) return;
  const subject = env('VAPID_SUBJECT');
  if (!/^(mailto:|https:\/\/)/.test(subject)) {
    throw new Error('VAPID_SUBJECT harus diawali "mailto:" (mis. mailto:kamu@gmail.com) atau "https://"');
  }
  webpush.setVapidDetails(subject, env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));
  db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function targetsFor(childId: string, cache: Map<string, Target[]>): Promise<Target[]> {
  const cached = cache.get(childId);
  if (cached) return cached;
  const { data, error } = await db.rpc('feeding_push_targets', { p_child: childId });
  if (error) throw error;
  const targets = (data ?? []) as Target[];
  cache.set(childId, targets);
  return targets;
}

async function sendOne(target: Target, payload: string): Promise<'ok' | 'gone' | 'failed'> {
  try {
    await webpush.sendNotification(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      payload,
      // A feeding reminder is useless hours later.
      { TTL: 30 * 60, urgency: 'high' },
    );
    return 'ok';
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) {
      await db.from('push_subscriptions').delete().eq('endpoint', target.endpoint);
      return 'gone';
    }
    console.error('push failed', status, (err as Error).message);
    return 'failed';
  }
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret) return new Response('CRON_SECRET belum diisi di Edge Function Secrets', { status: 500 });
  if (req.headers.get('x-cron-secret') !== secret) {
    return new Response('forbidden', { status: 403 });
  }

  try {
    init();
  } catch (err) {
    console.error('init failed', err);
    return new Response(`init failed: ${(err as Error).message}`, { status: 500 });
  }

  const { data, error } = await db.rpc('feeding_claim_due', { p_limit: 100 });
  if (error) {
    console.error('claim failed', error);
    return new Response(error.message, { status: 500 });
  }

  const due = (data ?? []) as Due[];
  const cache = new Map<string, Target[]>();
  const stats = { notifications: due.length, ok: 0, gone: 0, failed: 0 };

  for (const n of due) {
    const payload = JSON.stringify({ title: n.title, body: n.body, url: n.url, tag: n.tag });
    const targets = await targetsFor(n.child_id, cache);
    const results = await Promise.all(targets.map((t) => sendOne(t, payload)));
    for (const r of results) stats[r] += 1;
  }

  if (due.length) {
    const { error: finishError } = await db.rpc('feeding_finish', { p_ids: due.map((d) => d.id) });
    if (finishError) console.error('finish failed', finishError);
  }

  return Response.json(stats);
});
