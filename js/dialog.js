// Themed replacements for window.alert / window.confirm. Both return a
// Promise, so call sites read `if (!(await confirmDialog('...'))) return;`.
// Phones get a bottom sheet, wider screens a centred card (same as the pickers).

let queue = Promise.resolve();

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = String(str ?? '');
  return div.innerHTML;
}

const ICONS = {
  danger: '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
  question: '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
  error: '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>',
  info: '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
};

function open({ title, message, tone, buttons }) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'dlg-overlay';
    overlay.setAttribute('role', 'presentation');

    const buttonHtml = buttons
      .map(
        (b, i) =>
          `<button type="button" data-dlg="${i}" class="dlg-btn ${b.primary ? `dlg-btn-primary${tone === 'danger' ? ' dlg-btn-danger' : ''}` : 'dlg-btn-ghost'}">${escapeHtml(b.label)}</button>`
      )
      .join('');

    overlay.innerHTML = `
      <div class="dlg-panel" role="${buttons.length > 1 ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-message">
        <div class="dlg-icon dlg-icon-${tone}">${ICONS[tone] || ICONS.info}</div>
        <h2 id="dlg-title" class="dlg-title">${escapeHtml(title)}</h2>
        ${message ? `<p id="dlg-message" class="dlg-message">${escapeHtml(message)}</p>` : ''}
        <div class="dlg-actions">${buttonHtml}</div>
      </div>`;

    const cancelIndex = buttons.findIndex((b) => b.cancel);
    let closed = false;
    const finish = (index) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.classList.remove('dlg-open');
      document.documentElement.classList.remove('dlg-lock');
      setTimeout(() => overlay.remove(), 180);
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus({ preventScroll: true });
      resolve(buttons[index]?.value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(cancelIndex >= 0 ? cancelIndex : buttons.length - 1);
      } else if (event.key === 'Tab') {
        // Keep focus inside the dialog.
        const focusable = [...overlay.querySelectorAll('button')];
        const i = focusable.indexOf(document.activeElement);
        const next = event.shiftKey ? i - 1 : i + 1;
        event.preventDefault();
        focusable[(next + focusable.length) % focusable.length].focus();
      }
    };

    overlay.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-dlg]');
      if (btn) return finish(Number(btn.dataset.dlg));
      if (event.target === overlay) finish(cancelIndex >= 0 ? cancelIndex : buttons.length - 1);
    });
    document.addEventListener('keydown', onKey, true);

    document.body.appendChild(overlay);
    document.documentElement.classList.add('dlg-lock');
    requestAnimationFrame(() => {
      if (!closed) overlay.classList.add('dlg-open');
    });
    // For destructive actions start on "Batal", so Enter doesn't delete by accident.
    const focusIndex = tone === 'danger' && cancelIndex >= 0 ? cancelIndex : buttons.findIndex((b) => b.primary);
    overlay.querySelector(`[data-dlg="${Math.max(focusIndex, 0)}"]`).focus({ preventScroll: true });
  });
}

// One dialog at a time; later calls wait their turn.
function enqueue(options) {
  const run = queue.then(() => open(options));
  queue = run.catch(() => {});
  return run;
}

/**
 * Ask yes/no. Resolves true when confirmed.
 * @param {string} message
 * @param {{title?: string, confirmText?: string, cancelText?: string, danger?: boolean}} [options]
 */
export function confirmDialog(message, { title = 'Yakin?', confirmText = 'Ya, lanjut', cancelText = 'Batal', danger = false } = {}) {
  return enqueue({
    title,
    message,
    tone: danger ? 'danger' : 'question',
    buttons: [
      { label: cancelText, value: false, cancel: true },
      { label: confirmText, value: true, primary: true },
    ],
  });
}

/**
 * Show a message with a single button. Resolves when dismissed.
 * @param {string} message
 * @param {{title?: string, okText?: string, error?: boolean}} [options]
 */
export function alertDialog(message, { title, okText = 'Oke', error = false } = {}) {
  return enqueue({
    title: title || (error ? 'Ada masalah' : 'Info'),
    message,
    tone: error ? 'error' : 'info',
    buttons: [{ label: okText, value: undefined, primary: true, cancel: true }],
  });
}
