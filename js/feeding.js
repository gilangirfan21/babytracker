// Feeding (bottle / DBF) logic shared by menyusu.js and the Home dashboard.
// Pure functions only, no DOM, no DB.

export const KIND_LABEL = { bottle: 'Botol', dbf: 'DBF' };
export const KIND_ICON = { bottle: '🍼', dbf: '🤱' };

/** "06:00:00" → "06:00". */
export const hhmm = (time) => String(time || '').slice(0, 5);

export const sumMl = (logs) => logs.reduce((total, l) => total + (Number(l.amount_ml) || 0), 0);

export function formatMl(value) {
  return `${Math.round(Number(value) || 0).toLocaleString('id-ID')} cc`;
}

/** Local time "HH:MM" of an ISO timestamp. */
export function timeOf(iso) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function nowHHMM() {
  return timeOf(new Date().toISOString());
}

/** Local day "YYYY-MM-DD" + "HH:MM" → ISO timestamp. */
export function toISO(day, time) {
  return new Date(`${day}T${time}:00`).toISOString();
}

/**
 * Per-slot status for a day.
 * state: 'upcoming' | 'missed' | 'done' | 'short'
 */
export function slotStatus(slot, logs, now = new Date()) {
  const mine = logs.filter((l) => l.slot_id === slot.id);
  const got = sumMl(mine);
  const due = new Date(slot.scheduled_at) <= now;

  if (!mine.length) return { state: due ? 'missed' : 'upcoming', logs: mine, got, short: 0 };
  if (slot.kind === 'bottle' && slot.target_ml && got < Number(slot.target_ml)) {
    return { state: 'short', logs: mine, got, short: Number(slot.target_ml) - got };
  }
  return { state: 'done', logs: mine, got, short: 0 };
}

/** Totals for a day: plan targets vs what was logged (including extras). */
export function dayTotals(slots, logs) {
  const bottleSlots = slots.filter((s) => s.kind === 'bottle');
  const targetMl = bottleSlots.reduce((t, s) => t + (Number(s.target_ml) || 0), 0);
  const bottleLogs = logs.filter((l) => l.kind === 'bottle');
  const consumedMl = sumMl(bottleLogs);
  return {
    targetMl,
    consumedMl,
    shortMl: Math.max(0, targetMl - consumedMl),
    bottleCount: bottleLogs.length,
    bottlePlanned: bottleSlots.length,
    dbfCount: logs.filter((l) => l.kind === 'dbf').length,
    dbfPlanned: slots.filter((s) => s.kind === 'dbf').length,
  };
}

/** First slot of the day still waiting (upcoming or missed and unlogged). */
export function nextSlot(slots, logs, now = new Date()) {
  return slots.find((s) => slotStatus(s, logs, now).state === 'upcoming') || null;
}

// ---------------------------------------------------------------------------
// Plan building

const toMinutes = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};
const fromMinutes = (mins) => {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/**
 * Evenly spaced sessions from a start time.
 * pattern: 'bottle' | 'dbf' | 'alternate' (botol, DBF, botol, ...)
 * Times wrap past midnight and are returned sorted 00:00 → 23:59, since a
 * plan describes one calendar day.
 */
export function generateSlots({ count, start = '06:00', everyHours, pattern = 'bottle', targetMl = 120 }) {
  const n = Math.max(1, Math.min(24, Math.round(count)));
  const gap = (everyHours || 24 / n) * 60;
  const base = toMinutes(start);
  const slots = Array.from({ length: n }, (_, i) => {
    const kind = pattern === 'alternate' ? (i % 2 === 0 ? 'bottle' : 'dbf') : pattern;
    return { time: fromMinutes(base + i * gap), kind, target_ml: kind === 'bottle' ? targetMl : null };
  });
  return sortSlots(dedupeSlots(slots));
}

export function sortSlots(slots) {
  return [...slots].sort((a, b) => a.time.localeCompare(b.time));
}

function dedupeSlots(slots) {
  const seen = new Set();
  return slots.filter((s) => (seen.has(s.time) ? false : (seen.add(s.time), true)));
}

export const PRESETS = [
  { key: 'bottle8', label: '8× botol 120 cc', config: { count: 8, start: '06:00', everyHours: 3, pattern: 'bottle', targetMl: 120 } },
  { key: 'dbf8', label: '8× DBF', config: { count: 8, start: '06:00', everyHours: 3, pattern: 'dbf' } },
  { key: 'mix', label: '4× botol + 4× DBF', config: { count: 8, start: '06:00', everyHours: 3, pattern: 'alternate', targetMl: 120 } },
];

/** Problems with a plan's slot list, or null. */
export function validateSlots(slots) {
  if (!slots.length) return 'Tambahkan minimal satu sesi.';
  const times = new Set();
  for (const s of slots) {
    if (!/^\d{2}:\d{2}$/.test(s.time || '')) return 'Ada jam yang belum diisi.';
    if (times.has(s.time)) return `Jam ${s.time} dipakai dua kali.`;
    times.add(s.time);
    if (s.kind === 'bottle' && !(Number(s.target_ml) > 0 && Number(s.target_ml) < 1000)) {
      return `Target cc untuk jam ${s.time} harus 1–999.`;
    }
  }
  return null;
}
