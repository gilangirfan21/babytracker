// Child growth assessment, 0–5 years, against the WHO Child Growth Standards.
//
// Method follows the WHO anthro software:
//   z = ((y / M)^L − 1) / (L · S)
// with the "restricted" adjustment beyond ±3 SD for weight-based indicators
// (their distributions are skewed, so the LMS curve is extended linearly there).
//
// Status labels follow Permenkes RI No. 2 Tahun 2020 tentang Standar
// Antropometri Anak, which adopts the same WHO standards.

import { WHO } from './who-data.js';

export const SEX_OPTIONS = { male: 'Laki-laki', female: 'Perempuan' };

export const MAX_AGE_DAYS = 1826; // 5 years, end of the WHO tables
const DAY_MS = 24 * 60 * 60 * 1000;
const LENGTH_TO_HEIGHT_DAYS = 731; // WHO: recumbent length before 2 years, standing height after
const TERM_WEEKS = 37;
const FULL_TERM_DAYS = 280;
const CORRECTION_UNTIL_DAYS = 731; // corrected age is used up to 2 years

// ---------------------------------------------------------------------------
// Dates and age

/** Today as YYYY-MM-DD in the device's local time zone (not UTC). */
export function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseISO(value) {
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function daysBetween(from, to) {
  return Math.round((parseISO(to) - parseISO(from)) / DAY_MS);
}

export function addMonthsISO(value, months) {
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

export function addDaysISO(value, days) {
  return new Date(parseISO(value) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Calendar age between two dates: whole years, months, days. */
export function calendarAge(birthDate, onDate) {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [ty, tm, td] = onDate.slice(0, 10).split('-').map(Number);
  let months = (ty - by) * 12 + (tm - bm);
  let days = td - bd;
  if (days < 0) {
    months -= 1;
    days += new Date(Date.UTC(ty, tm - 1, 0)).getUTCDate();
  }
  return { years: Math.floor(months / 12), months: months % 12, totalMonths: months, days };
}

export function formatAge(birthDate, onDate) {
  if (daysBetween(birthDate, onDate) < 0) return 'sebelum lahir';
  if (daysBetween(birthDate, onDate) === 0) return 'Lahir';
  const age = calendarAge(birthDate, onDate);
  if (age.totalMonths === 0) return `${age.days} hari`;
  if (age.years === 0) return age.days ? `${age.months} bln ${age.days} hr` : `${age.months} bulan`;
  return age.months ? `${age.years} thn ${age.months} bln` : `${age.years} tahun`;
}

export function formatDate(value, style = 'long') {
  if (!value) return '';
  return new Date(parseISO(value)).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: style,
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Gestational age at birth in days, from HPHT and birth date. */
export function gestationalDaysAtBirth(hpht, birthDate) {
  if (!hpht || !birthDate) return null;
  return daysBetween(hpht, birthDate);
}

export function isPreterm(child) {
  return child.gestational_weeks_at_birth != null && child.gestational_weeks_at_birth < TERM_WEEKS;
}

/**
 * Age in days used for the WHO lookup. Preterm babies are assessed on corrected
 * age (chronological age minus the weeks born early) until 2 years.
 */
export function assessmentAgeDays(child, onDate, { corrected = true } = {}) {
  const chrono = daysBetween(child.birth_date, onDate);
  if (!corrected || !isPreterm(child) || chrono >= CORRECTION_UNTIL_DAYS) return chrono;
  const earlyDays = FULL_TERM_DAYS - child.gestational_weeks_at_birth * 7;
  return Math.max(0, chrono - earlyDays);
}

export function usesCorrectedAge(child, onDate) {
  return isPreterm(child) && daysBetween(child.birth_date, onDate) < CORRECTION_UNTIL_DAYS;
}

// ---------------------------------------------------------------------------
// LMS lookup and z-scores

function lmsAt(table, x) {
  if (!table.length || x < table[0][0] || x > table[table.length - 1][0]) return null;
  let lo = 0;
  let hi = table.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (table[mid][0] <= x) lo = mid;
    else hi = mid;
  }
  const a = table[lo];
  const b = table[hi];
  const t = b[0] === a[0] ? 0 : (x - a[0]) / (b[0] - a[0]);
  const mix = (i) => a[i] + (b[i] - a[i]) * t;
  return { L: mix(1), M: mix(2), S: mix(3) };
}

function valueAtZ({ L, M, S }, z) {
  return L === 0 ? M * Math.exp(S * z) : M * Math.pow(1 + L * S * z, 1 / L);
}

function zFromLms(lms, y, restricted) {
  const { L, M, S } = lms;
  let z = L === 0 ? Math.log(y / M) / S : (Math.pow(y / M, L) - 1) / (L * S);
  if (restricted) {
    if (z > 3) {
      const sd3 = valueAtZ(lms, 3);
      z = 3 + (y - sd3) / (sd3 - valueAtZ(lms, 2));
    } else if (z < -3) {
      const sd3 = valueAtZ(lms, -3);
      z = -3 + (y - sd3) / (valueAtZ(lms, -2) - sd3);
    }
  }
  return z;
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26), good to ~1e-7. */
function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

export function formatPercentile(z) {
  const p = normalCdf(z) * 100;
  if (p < 0.1) return '<P0,1';
  if (p > 99.9) return '>P99,9';
  if (p < 1 || p > 99) return `P${p.toLocaleString('id-ID', { maximumFractionDigits: 1 })}`;
  return `P${Math.round(p)}`;
}

/**
 * Normalise a length/height reading to what the WHO table for this age expects:
 * under 2 years the table is recumbent length, from 2 years standing height.
 * Standing height runs ~0.7 cm shorter than lying length.
 */
export function adjustedLength(lengthCm, position, ageDays) {
  if (lengthCm == null) return null;
  const v = Number(lengthCm);
  if (ageDays < LENGTH_TO_HEIGHT_DAYS && position === 'standing') return v + 0.7;
  if (ageDays >= LENGTH_TO_HEIGHT_DAYS && position === 'recumbent') return v - 0.7;
  return v;
}

export function defaultPosition(ageDays) {
  return ageDays < LENGTH_TO_HEIGHT_DAYS ? 'recumbent' : 'standing';
}

// ---------------------------------------------------------------------------
// Indicators

// Tone: 'ok' (hijau), 'warn' (kuning), 'alert' (merah).
const CLASSIFY = {
  wfa: (z) =>
    z < -3 ? ['Berat badan sangat kurang', 'alert']
    : z < -2 ? ['Berat badan kurang', 'warn']
    : z > 1 ? ['Risiko berat badan lebih', 'warn']
    : ['Berat badan normal', 'ok'],
  lhfa: (z) =>
    z < -3 ? ['Sangat pendek', 'alert']
    : z < -2 ? ['Pendek', 'warn']
    : z > 3 ? ['Tinggi', 'warn']
    : ['Normal', 'ok'],
  hcfa: (z) =>
    z < -2 ? ['Di bawah normal', 'alert']
    : z > 2 ? ['Di atas normal', 'alert']
    : ['Normal', 'ok'],
  wfl: (z) =>
    z < -3 ? ['Gizi buruk', 'alert']
    : z < -2 ? ['Gizi kurang', 'warn']
    : z > 3 ? ['Obesitas', 'alert']
    : z > 2 ? ['Gizi lebih', 'warn']
    : z > 1 ? ['Berisiko gizi lebih', 'warn']
    : ['Gizi baik', 'ok'],
};

// WHO anthro flags these as biologically implausible — almost always a typo.
const IMPLAUSIBLE = { wfa: [-6, 5], lhfa: [-6, 6], hcfa: [-5, 5], wfl: [-5, 5] };

export const INDICATORS = {
  wfa: { short: 'BB/U', label: 'Berat badan menurut umur', field: 'weight_kg', unit: 'kg', xAxis: 'age' },
  lhfa: { short: 'PB/U', label: 'Panjang/tinggi badan menurut umur', field: 'length_cm', unit: 'cm', xAxis: 'age' },
  hcfa: { short: 'LK/U', label: 'Lingkar kepala menurut umur', field: 'head_circumference_cm', unit: 'cm', xAxis: 'age' },
  wfl: { short: 'BB/PB', label: 'Berat badan menurut panjang/tinggi', field: 'weight_kg', unit: 'kg', xAxis: 'length' },
};

/** Curve table for an indicator. For wfl, the table depends on age (length vs height). */
export function tableFor(indicator, sex, ageDays = 0) {
  if (indicator === 'wfl') return (ageDays < LENGTH_TO_HEIGHT_DAYS ? WHO.wfl : WHO.wfh)[sex];
  return WHO[indicator][sex];
}

/** The x position of a measurement on an indicator's chart. */
function xFor(indicator, m, ageDays) {
  if (indicator === 'wfl') return adjustedLength(m.length_cm, m.length_position, ageDays);
  return ageDays;
}

function yFor(indicator, m, ageDays) {
  if (indicator === 'lhfa') return adjustedLength(m.length_cm, m.length_position, ageDays);
  return m[INDICATORS[indicator].field] == null ? null : Number(m[INDICATORS[indicator].field]);
}

/** Assess one indicator for one measurement. Returns null when it can't be computed. */
export function assessIndicator(indicator, child, m, opts = {}) {
  if (!child.sex || !child.birth_date) return null;
  const ageDays = assessmentAgeDays(child, m.measurement_date, opts);
  if (ageDays < 0 || ageDays > MAX_AGE_DAYS) return null;
  if (indicator === 'wfl' && m.length_cm == null) return null;

  const y = yFor(indicator, m, ageDays);
  if (y == null || !(y > 0)) return null;
  const x = xFor(indicator, m, ageDays);
  const lms = lmsAt(tableFor(indicator, child.sex, ageDays), x);
  if (!lms) return null;

  const z = zFromLms(lms, y, indicator === 'wfa' || indicator === 'wfl');
  const [status, tone] = CLASSIFY[indicator](z);
  const [lo, hi] = IMPLAUSIBLE[indicator];

  return {
    indicator,
    ...INDICATORS[indicator],
    value: Number(m[INDICATORS[indicator].field]),
    x,
    z,
    percentile: formatPercentile(z),
    status,
    tone,
    implausible: z < lo || z > hi,
    median: valueAtZ(lms, 0),
  };
}

export function assessMeasurement(child, m, opts = {}) {
  return Object.keys(INDICATORS)
    .map((key) => assessIndicator(key, child, m, opts))
    .filter(Boolean);
}

// Percentile lines drawn on the charts: P3, P15, P50, P85, P97.
export const CURVE_Z = [
  { z: -1.881, label: 'P3' },
  { z: -1.036, label: 'P15' },
  { z: 0, label: 'P50' },
  { z: 1.036, label: 'P85' },
  { z: 1.881, label: 'P97' },
];

/** Sample an indicator's percentile curves between x0 and x1. */
export function curveSeries(indicator, sex, x0, x1, { ageDays = 0, steps = 120 } = {}) {
  const table = tableFor(indicator, sex, ageDays);
  const minX = Math.max(x0, table[0][0]);
  const maxX = Math.min(x1, table[table.length - 1][0]);
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const x = minX + ((maxX - minX) * i) / steps;
    const lms = lmsAt(table, x);
    if (lms) out.push({ x, values: CURVE_Z.map((c) => valueAtZ(lms, c.z)) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Trend and schedule

const MAJOR_Z = CURVE_Z.map((c) => c.z);

/**
 * Trend warnings between the two most recent measurements with a weight:
 * crossing two percentile lines downward, or weight not going up (KMS "T").
 */
export function weightTrend(child, rows) {
  const weighed = rows
    .filter((r) => r.weight_kg != null)
    .sort((a, b) => a.measurement_date.localeCompare(b.measurement_date));
  if (weighed.length < 2) return null;

  const prev = weighed[weighed.length - 2];
  const last = weighed[weighed.length - 1];
  const a = assessIndicator('wfa', child, prev);
  const b = assessIndicator('wfa', child, last);
  if (!a || !b) return null;

  const crossed = MAJOR_Z.filter((z) => a.z > z && b.z < z).length;
  if (crossed >= 2) {
    return { tone: 'warn', text: 'Kurva berat turun melewati 2 garis persentil sejak pengukuran sebelumnya. Sebaiknya konsultasikan ke dokter/bidan.' };
  }
  const gap = daysBetween(prev.measurement_date, last.measurement_date);
  if (gap >= 21 && Number(last.weight_kg) <= Number(prev.weight_kg)) {
    return { tone: 'warn', text: 'Berat badan tidak naik dibanding pengukuran sebelumnya.' };
  }
  return null;
}

/**
 * Recommended interval between measurements (IDAI): monthly under 1 year,
 * every 3 months until 3 years, every 6 months until 5 years.
 */
function intervalMonths(ageDays) {
  if (ageDays < 365) return 1;
  if (ageDays < 3 * 365) return 3;
  return 6;
}

export function nextMeasurementDate(child, rows) {
  const last = rows
    .map((r) => r.measurement_date)
    .sort()
    .pop() || child.birth_date;
  const ageDays = daysBetween(child.birth_date, last);
  const next = addMonthsISO(last, intervalMonths(ageDays));
  if (daysBetween(child.birth_date, next) > MAX_AGE_DAYS) return null;
  return next;
}
