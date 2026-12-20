// Web Push subscription for this device.
//
// The service worker only exists in a build (`npm run build` + preview, or the
// deployed site); under `npm run dev` there is no registration and push is
// reported as unavailable.

import { db } from './db.js';

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY;

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

async function registration() {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) || null;
}

/**
 * Where this device stands, with a reason when push can't be used:
 *   { state: 'unsupported' | 'ios-install' | 'no-sw' | 'no-key' | 'denied' | 'off' | 'on', message }
 */
export async function pushStatus() {
  if (isIOS() && !isStandalone()) {
    return {
      state: 'ios-install',
      message: 'Di iPhone/iPad, tambahkan dulu ke Layar Utama (Share → Add to Home Screen), lalu buka dari ikon itu.',
    };
  }
  if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) {
    return { state: 'unsupported', message: 'Browser ini tidak mendukung notifikasi push.' };
  }
  if (!VAPID_PUBLIC_KEY) {
    return { state: 'no-key', message: 'VITE_VAPID_PUBLIC_KEY belum diisi, notifikasi belum bisa diaktifkan.' };
  }
  const reg = await registration();
  if (!reg) {
    return { state: 'no-sw', message: 'Notifikasi hanya aktif di versi build/terpasang (bukan npm run dev).' };
  }
  if (Notification.permission === 'denied') {
    return { state: 'denied', message: 'Notifikasi diblokir. Izinkan lagi lewat pengaturan situs di browser.' };
  }
  const sub = await reg.pushManager.getSubscription();
  return sub
    ? { state: 'on', message: 'Notifikasi aktif di perangkat ini.' }
    : { state: 'off', message: 'Notifikasi belum aktif di perangkat ini.' };
}

async function saveSubscription(sub) {
  const json = sub.toJSON();
  const { error } = await db.rpc('save_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys.p256dh,
    p_auth: json.keys.auth,
    p_user_agent: navigator.userAgent.slice(0, 300),
  });
  if (error) throw error;
}

/** Ask permission (must run from a click) and register this device. */
export async function enablePush() {
  const reg = await registration();
  if (!reg) throw new Error('Service worker belum aktif.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Izin notifikasi tidak diberikan.');

  const sub =
    (await reg.pushManager.getSubscription()) ||
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    }));
  await saveSubscription(sub);
}

export async function disablePush() {
  const reg = await registration();
  const sub = reg && (await reg.pushManager.getSubscription());
  if (!sub) return;
  await db.rpc('delete_push_subscription', { p_endpoint: sub.endpoint });
  await sub.unsubscribe();
}

/**
 * Re-link an existing subscription to whoever is logged in now (the same phone
 * may switch accounts). Silent; safe to call on every page load.
 */
export async function refreshPushOwner() {
  try {
    const reg = await registration();
    const sub = reg && (await reg.pushManager.getSubscription());
    if (sub && Notification.permission === 'granted') await saveSubscription(sub);
  } catch {
    /* best effort */
  }
}

/** Local notification to check that this device shows them at all. */
export async function testNotification() {
  const reg = await registration();
  if (!reg) throw new Error('Service worker belum aktif.');
  await reg.showNotification('🍼 Tes notifikasi', {
    body: 'Kalau ini muncul, perangkat ini siap menerima pengingat minum.',
    icon: 'assets/pwa-192x192.png',
    badge: 'assets/pwa-64x64.png',
    tag: 'feeding-test',
  });
}
