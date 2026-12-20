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
//
// Tombol "✓ Habis" di notifikasi: service worker POST { action: 'done', token }
// ke fungsi ini juga (tanpa x-cron-secret). Token = HMAC per slot + per akun
// penerima, ditandatangani pakai turunan CRON_SECRET, berlaku 24 jam.

import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

type Due = {
  id: number; child_id: string; title: string; body: string; url: string; tag: string;
  slot_id: string | null; slot_kind: 'bottle' | 'dbf' | null; target_ml: number | null;
};
type Target = { endpoint: string; p256dh: string; auth: string; user_id: string };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
};
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Signed action tokens: base64url(json) + "." + base64url(hmac-sha256).

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

let hmacKey: { secret: string; key: CryptoKey } | null = null;
async function actionKey(secret: string) {
  // Derived, not the cron secret itself.
  if (hmacKey?.secret !== secret) {
    const key = await crypto.subtle.importKey(
      'raw', enc.encode(`push-action:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
    );
    hmacKey = { secret, key };
  }
  return hmacKey.key;
}

async function signToken(secret: string, slot: string, user: string) {
  const body = b64url(enc.encode(JSON.stringify({ s: slot, u: user, e: Date.now() + TOKEN_TTL_MS })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await actionKey(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

async function verifyToken(secret: string, token: string): Promise<{ s: string; u: string } | null> {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  try {
    const valid = await crypto.subtle.verify('HMAC', await actionKey(secret), fromB64url(sig), enc.encode(body));
    if (!valid) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    if (typeof data.s !== 'string' || typeof data.u !== 'string' || !(data.e > Date.now())) return null;
    return data;
  } catch {
    return null;
  }
}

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

async function handleAction(req: Request, secret: string): Promise<Response> {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });
  let input: { action?: string; token?: string };
  try {
    input = await req.json();
  } catch {
    return reply({ status: 'bad_request' }, 400);
  }
  if (input.action !== 'done') return reply({ status: 'bad_request' }, 400);
  const claims = await verifyToken(secret, input.token ?? '');
  if (!claims) return reply({ status: 'invalid_token' }, 403);

  try {
    init();
  } catch (err) {
    return reply({ status: 'error', message: (err as Error).message }, 500);
  }
  const { data, error } = await db.rpc('feeding_log_from_push', { p_slot: claims.s, p_user: claims.u });
  if (error) {
    console.error('log_from_push failed', error);
    return reply({ status: 'error', message: error.message }, 500);
  }
  const row = (data ?? [])[0] ?? { status: 'error' };
  return reply(row, row.status === 'forbidden' ? 403 : 200);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

  const secret = Deno.env.get('CRON_SECRET');
  if (!secret) return new Response('CRON_SECRET belum diisi di Edge Function Secrets', { status: 500 });

  // Tapped "✓ Habis" on a notification: no cron header, a signed token instead.
  if (!req.headers.get('x-cron-secret')) return handleAction(req, secret);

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

  const actionUrl = `${env('SUPABASE_URL')}/functions/v1/send-push`;
  for (const n of due) {
    const targets = await targetsFor(n.child_id, cache);
    const results = await Promise.all(
      targets.map(async (t) => {
        const message: Record<string, unknown> = { title: n.title, body: n.body, url: n.url, tag: n.tag };
        // Reminders get buttons: "✓ Habis 120 cc" logs it from the notification.
        if (n.slot_id) {
          message.action = {
            url: actionUrl,
            token: await signToken(secret, n.slot_id, t.user_id),
            kind: n.slot_kind,
            target_ml: n.target_ml,
            slot_id: n.slot_id,
          };
        }
        return sendOne(t, JSON.stringify(message));
      }),
    );
    for (const r of results) stats[r] += 1;
  }

  if (due.length) {
    const { error: finishError } = await db.rpc('feeding_finish', { p_ids: due.map((d) => d.id) });
    if (finishError) console.error('finish failed', finishError);
  }

  return Response.json(stats);
});
