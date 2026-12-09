import { getThemeMode, setThemeMode } from '../../theme.js';

// Settings > Appearance. Light / Dark / System. Saved in this browser.
const OPTIONS = [
  { key: 'light', label: 'Light', desc: 'Bright surfaces. Best in well-lit shops.' },
  { key: 'dark', label: 'Dark', desc: 'Dim surfaces. Easier on the eyes at night.' },
  { key: 'system', label: 'System', desc: 'Match this device automatically.' },
];

function preview(key) {
  // "system" shows both themes split down the middle
  if (key === 'system') {
    return `<div class="theme-preview theme-preview--split"><div class="theme-preview theme-preview--light"></div><div class="theme-preview theme-preview--dark"></div></div>`;
  }
  return `<div class="theme-preview theme-preview--${key}">
      <span class="tp-rail"></span><span class="tp-body"><i class="tp-bar"></i><i class="tp-card"></i><i class="tp-card short"></i></span>
    </div>`;
}

export function renderAppearancePane(target) {
  const current = getThemeMode();

  target.innerHTML = `
    <h2 class="st-card-title">Appearance</h2>
    <div class="st-card-sub">Choose how QuickSell looks on this device.</div>
    <div class="theme-options" role="radiogroup" aria-label="Theme">
      ${OPTIONS.map((o) => `
        <button type="button" class="theme-option ${current === o.key ? 'selected' : ''}"
                role="radio" aria-checked="${current === o.key}" data-theme-mode="${o.key}">
          ${preview(o.key)}
          <span class="theme-option-label">${o.label}</span>
          <span class="theme-option-desc">${o.desc}</span>
        </button>`).join('')}
    </div>
    <div class="st-card-sub" style="padding-bottom:24px;">This preference is saved in this browser only.</div>`;

  target.querySelectorAll('[data-theme-mode]').forEach((btn) => {
    btn.onclick = () => {
      setThemeMode(btn.dataset.themeMode);
      target.querySelectorAll('[data-theme-mode]').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('selected', on);
        b.setAttribute('aria-checked', String(on));
      });
    };
  });
}
