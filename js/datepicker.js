// Themed date picker (flatpickr) for every <input type="date">.
//
// The original input keeps its ISO value (YYYY-MM-DD) so form code keeps
// reading `.value` as before; flatpickr shows a friendly "29 November 2026"
// in a separate visible input. On phones it falls back to the native picker.
//
// The header is our own: a "November 2026 ▾" button that opens a 12-month
// grid with year arrows — the OS <select> flatpickr ships with can't be themed.
//
// flatpickr's base stylesheet is imported from css/app.css (before our theme),
// so the theme wins on equal specificity.
//
// Setting a value from code must go through setDateValue(), otherwise the
// visible input and the calendar don't follow.

import flatpickr from 'flatpickr';
import { Indonesian } from 'flatpickr/dist/l10n/id.js';

const ICON_CALENDAR = '<svg class="dp-icon" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/></svg>';
const CHEVRON_DOWN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
const CHEVRON_LEFT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>';
const CHEVRON_RIGHT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';

// ---------------------------------------------------------------------------
// Month / year panel

function setupHeader(fp) {
  const monthBar = fp.calendarContainer.querySelector('.flatpickr-month');
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'dp-title';
  monthBar.appendChild(title);

  const panel = document.createElement('div');
  panel.className = 'dp-panel';
  panel.hidden = true;
  fp.calendarContainer.appendChild(panel);

  let panelYear = fp.currentYear;
  const max = fp.config.maxDate;

  const renderTitle = () => {
    title.innerHTML = `<span>${fp.l10n.months.longhand[fp.currentMonth]} ${fp.currentYear}</span>${CHEVRON_DOWN}`;
    title.setAttribute('aria-expanded', String(!panel.hidden));
  };

  const renderPanel = () => {
    const selected = fp.selectedDates[0];
    const months = fp.l10n.months.shorthand
      .map((name, m) => {
        const future = max && (panelYear > max.getFullYear() || (panelYear === max.getFullYear() && m > max.getMonth()));
        const isSelected = selected && selected.getFullYear() === panelYear && selected.getMonth() === m;
        const isShown = fp.currentYear === panelYear && fp.currentMonth === m;
        const cls = ['dp-month', isSelected && 'is-selected', isShown && 'is-shown'].filter(Boolean).join(' ');
        return `<button type="button" class="${cls}" data-month="${m}" ${future ? 'disabled' : ''}>${name}</button>`;
      })
      .join('');
    const nextDisabled = max && panelYear >= max.getFullYear();

    panel.innerHTML = `
      <div class="dp-panel-head">
        <button type="button" class="dp-nav" data-year="-1" aria-label="Tahun sebelumnya">${CHEVRON_LEFT}</button>
        <span class="dp-panel-year">${panelYear}</span>
        <button type="button" class="dp-nav" data-year="1" aria-label="Tahun berikutnya" ${nextDisabled ? 'disabled' : ''}>${CHEVRON_RIGHT}</button>
      </div>
      <div class="dp-month-grid">${months}</div>`;
  };

  const openPanel = () => {
    panelYear = fp.currentYear;
    renderPanel();
    panel.hidden = false;
    renderTitle();
  };
  const closePanel = () => {
    panel.hidden = true;
    renderTitle();
  };

  title.addEventListener('click', () => (panel.hidden ? openPanel() : closePanel()));
  panel.addEventListener('click', (event) => {
    const yearStep = event.target.closest('[data-year]');
    if (yearStep && !yearStep.disabled) {
      panelYear += Number(yearStep.dataset.year);
      renderPanel();
      return;
    }
    const month = event.target.closest('[data-month]');
    if (month && !month.disabled) {
      fp.changeYear(panelYear);
      fp.changeMonth(Number(month.dataset.month), false);
      closePanel();
    }
  });

  fp._dpRenderTitle = renderTitle;
  fp._dpClosePanel = closePanel;
  renderTitle();
}

function setupFooter(fp) {
  const footer = document.createElement('div');
  footer.className = 'dp-footer';
  footer.innerHTML = '<button type="button" class="dp-clear">Hapus</button><button type="button" class="dp-today">Hari ini</button>';
  footer.querySelector('.dp-clear').addEventListener('click', () => {
    fp.clear();
    fp.close();
  });
  footer.querySelector('.dp-today').addEventListener('click', () => {
    fp.setDate(new Date(), true);
    fp.close();
  });
  fp.calendarContainer.appendChild(footer);
}

// ---------------------------------------------------------------------------

/** Upgrade every date input under `root`. Options: { maxToday: true } caps at today. */
export function initDatePickers(root = document, { maxToday = true } = {}) {
  root.querySelectorAll('input[type="date"]').forEach((input) => {
    if (input._flatpickr) return;

    const wrap = document.createElement('div');
    wrap.className = 'dp-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    wrap.insertAdjacentHTML('beforeend', ICON_CALENDAR);

    const refresh = (_d, _s, fp) => fp._dpRenderTitle && fp._dpRenderTitle();

    flatpickr(input, {
      locale: Indonesian,
      dateFormat: 'Y-m-d',
      altInput: true,
      altFormat: 'j F Y',
      maxDate: maxToday ? 'today' : null,
      monthSelectorType: 'static',
      prevArrow: CHEVRON_LEFT,
      nextArrow: CHEVRON_RIGHT,
      onReady: (_d, _s, fp) => {
        if (fp.isMobile) return; // native picker on phones
        fp.calendarContainer.classList.add('dp-calendar');
        setupHeader(fp);
        setupFooter(fp);
        if (fp.altInput) fp.altInput.placeholder = 'Pilih tanggal';
      },
      onMonthChange: refresh,
      onYearChange: refresh,
      onOpen: (_d, _s, fp) => fp._dpClosePanel && fp._dpClosePanel(),
    });
  });
}

/** Set a date input's value from code, keeping flatpickr in sync. */
export function setDateValue(input, value) {
  if (input._flatpickr) input._flatpickr.setDate(value || null, false);
  else input.value = value || '';
}
