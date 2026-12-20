// Small shared view helpers.

export function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text == null ? '' : String(text);
  return div.innerHTML;
}

const TONE_STYLES = {
  ok: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  warn: 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  alert: 'border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-400',
};

const TONE_DOT = { ok: 'bg-emerald-500', warn: 'bg-amber-500', alert: 'bg-red-500' };

export function toneBadge(tone, text) {
  return `<span class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${TONE_STYLES[tone]}">
    <span class="h-1.5 w-1.5 rounded-full ${TONE_DOT[tone]}"></span>${escapeHtml(text)}</span>`;
}

export function toneText(tone) {
  return {
    ok: 'text-emerald-700 dark:text-emerald-400',
    warn: 'text-amber-700 dark:text-amber-400',
    alert: 'text-red-700 dark:text-red-400',
  }[tone];
}

export function formatNumber(value, digits = 2) {
  return Number(value).toLocaleString('id-ID', { maximumFractionDigits: digits });
}

/** A duration in ms as "45m", "2j 35m" or "1 hari 3j". */
export function formatGap(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    return `${d} hari${h % 24 ? ` ${h % 24}j` : ''}`;
  }
  if (!h) return `${m}m`;
  return m ? `${h}j ${m}m` : `${h}j`;
}

// Small outlined action buttons (Edit / Hapus) on list cards.
export const ACTION_BUTTON =
  'rounded-full border border-neutral-200 px-3 py-1 text-xs text-neutral-600 transition hover:border-orange-500 hover:text-orange-500 dark:border-neutral-700 dark:text-neutral-400';
export const ACTION_BUTTON_DANGER =
  'rounded-full border border-neutral-200 px-3 py-1 text-xs text-neutral-600 transition hover:border-red-500 hover:text-red-500 dark:border-neutral-700 dark:text-neutral-400';

export const INPUT_CLASS =
  'mt-2 w-full rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-neutral-900 placeholder-neutral-400 outline-none transition focus:border-orange-500 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100 dark:placeholder-neutral-600';

/** Give every `[data-input]` the shared input look, keeping its own classes. */
export function styleInputs(root = document) {
  root.querySelectorAll('[data-input]').forEach((el) => el.classList.add(...INPUT_CLASS.split(' ')));
}

export function statusSetter(el) {
  return (message, tone = 'info') => {
    const tones = {
      info: 'text-neutral-500 dark:text-neutral-400',
      error: 'text-orange-500 dark:text-orange-400',
      success: 'text-neutral-600 dark:text-neutral-300',
    };
    el.className = `text-sm ${tones[tone]}`;
    el.textContent = message;
  };
}
