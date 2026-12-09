// ---------------------------------------------------------------------------
// Theme engine. Modes: 'light' | 'dark' | 'system'.
// The chosen mode is remembered in this browser (localStorage). The resolved
// theme is written to <html data-theme="light|dark">, which css/tokens.css reads.
// index.html applies the saved theme in an inline script before first paint,
// so there is no flash of the wrong theme on load.
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'qs-theme';
export const THEME_MODES = ['light', 'dark', 'system'];

const prefersDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches === true;

export function getThemeMode() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return THEME_MODES.includes(saved) ? saved : 'light';
  } catch {
    return 'light';
  }
}

export function resolveTheme(mode = getThemeMode()) {
  if (mode === 'system') return prefersDark() ? 'dark' : 'light';
  return mode === 'dark' ? 'dark' : 'light';
}

export function applyTheme(mode = getThemeMode()) {
  const theme = resolveTheme(mode);
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0b1220' : '#f8fafc');
  return theme;
}

export function setThemeMode(mode) {
  if (!THEME_MODES.includes(mode)) return;
  try { localStorage.setItem(STORAGE_KEY, mode); } catch { /* private mode: still apply for this session */ }
  applyTheme(mode);
}

export function initTheme() {
  applyTheme();
  // follow the OS when the user picked "System"
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (getThemeMode() === 'system') applyTheme('system');
  });
}
