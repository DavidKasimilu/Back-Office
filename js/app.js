import { confirmDialog } from './components/Confirm.js';
import { initTheme } from './theme.js';
import { initNav, refreshNav } from './nav.js';
import { loadShopFeatures, blockingFeature } from './components/featureGate.js';
import { loadShopAddons } from './components/addons.js';
import { Auth } from './auth.js';
import { globalState } from './state.js';
import { navigate } from './router.js';
import { Toast } from './components/Toast.js';
import { DeviceTracker } from './components/DeviceTracker.js';
import { supabase } from './supabaseClient.js';
import { openSearchModal } from './components/CommandPalette.js';
import { enhanceSelects, autoEnhanceSelects } from './components/FilterSelect.js';

let pendingAuthEmail = '';
let realtimeChannel = null;
let accessGuardChannel = null;
let accessGuardTimer = null;

document.addEventListener('DOMContentLoaded', async () => {
  // 0. Theme (light / dark / system)
  initTheme();

  // 1. Sidebar first: it renders the profile / sign-out buttons the binders below look up by id
  initNav();

  // 2. Icon rendering for the static markup
  if (window.lucide) {
    window.lucide.createIcons();
  }

  // 3. Bind DOM Handlers
  bindAuthFormTransitions();
  bindAuthActions();
  bindProfileDrawer();
  bindGlobalNavActions();
  bindGlobalSearch();

  // 4. Subscribe UI updates to Global State
  globalState.subscribe((state) => {
    updateTopBarUserMeta(state);
  });

  // 5. Session Validation & Device Tracker Activation
  try {
    const sessionState = await Auth.syncSession();
    if (!sessionState?.user) {
      tearDownRealtime();
      DeviceTracker.stopTracking();
      showAuthOverlay(true);
    } else {
      showAuthOverlay(false);
      DeviceTracker.startTracking();
      
      const activeShopId = globalState.activeShopId || sessionState.profile?.shop_id;
      loadShopFeatures();
      // Email add-on: wait a moment for the answer so email features never flash on a business that has them off
      await Promise.race([loadShopAddons().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
      if (activeShopId) {
        setupGlobalRealtime(activeShopId);
      }
      setupAccessGuard(sessionState.user?.id, sessionState.accessRole?.id);

      navigate(); // Mount initial hash route
    }
  } catch (err) {
    console.error('Session bootstrap failed:', err);
    tearDownRealtime();
    tearDownAccessGuard();
    DeviceTracker.stopTracking();
    showAuthOverlay(true);
  } finally {
    endBoot();
  }
});

// Lift the startup splash once we know whether to show sign-in or the app.
function endBoot() {
  window.clearTimeout(bootSafetyTimer);
  document.documentElement.classList.remove('booting');
  const splash = document.getElementById('boot-splash');
  if (splash) splash.remove();
}
// Safety net: if the session check hangs (bad network), show sign-in rather than a blank splash forever.
const bootSafetyTimer = window.setTimeout(() => { showAuthOverlay(true); endBoot(); }, 12000);

// =========================================================================
// Backoffice access guard: if an admin turns Back office access off for this person's role
// (or reassigns them to a more restrictive one, or deactivates them) while they're already signed
// in here, this notices and signs them out - instead of the change only taking effect next login.
// =========================================================================
function setupAccessGuard(userId, roleId) {
  if (!supabase || !userId) return;
  tearDownAccessGuard();

  const recheck = () => handleAccessRecheck();

  let channel = supabase
    .channel(`backoffice_access_guard_${userId}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` }, recheck);
  if (roleId) {
    channel = channel.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'access_roles', filter: `id=eq.${roleId}` }, recheck);
  }
  accessGuardChannel = channel.subscribe();

  // A safety net alongside realtime: catches anything realtime missed (a dropped connection, or a
  // role swap that changes which access_roles row applies, which the filter above can't foresee).
  accessGuardTimer = window.setInterval(recheck, 3 * 60 * 1000);
}

function tearDownAccessGuard() {
  if (accessGuardChannel && supabase) {
    supabase.removeChannel(accessGuardChannel);
    accessGuardChannel = null;
  }
  if (accessGuardTimer) {
    window.clearInterval(accessGuardTimer);
    accessGuardTimer = null;
  }
}

async function handleAccessRecheck() {
  const stillAllowed = await Auth.recheckAccess();
  if (stillAllowed) return;

  tearDownRealtime();
  tearDownAccessGuard();
  DeviceTracker.stopTracking();
  switchAuthView('form-login');
  showAuthOverlay(true);
  Toast.error(Auth.lastRejection || 'Your access has changed. Please sign in again.');
}

// =========================================================================
// Supabase Real-Time Channel Synchronization
// =========================================================================
function setupGlobalRealtime(shopId) {
  if (!supabase || !shopId) return;

  tearDownRealtime();

  realtimeChannel = supabase
    .channel(`backoffice_shop_${shopId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'products', filter: `shop_id=eq.${shopId}` },
      (payload) => {
        if (payload.eventType === 'DELETE') {
          globalState.removeEntity('products', payload.old.id);
        } else {
          globalState.upsertEntity('products', payload.new);
        }
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'categories', filter: `shop_id=eq.${shopId}` },
      (payload) => {
        if (payload.eventType === 'DELETE') {
          globalState.removeEntity('categories', payload.old.id);
        } else {
          globalState.upsertEntity('categories', payload.new);
        }
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'inventory', filter: `shop_id=eq.${shopId}` },
      (payload) => {
        globalState.upsertEntity('inventory', payload.new);
      }
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'orders', filter: `shop_id=eq.${shopId}` },
      (payload) => {
        globalState.upsertEntity('orders', payload.new);
        Toast.info(`Incoming sale recorded: #${payload.new.receipt_no}`);
      }
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'orders', filter: `shop_id=eq.${shopId}` },
      (payload) => {
        globalState.upsertEntity('orders', payload.new);
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'customers', filter: `shop_id=eq.${shopId}` },
      (payload) => {
        if (payload.eventType === 'DELETE') {
          globalState.removeEntity('customers', payload.old.id);
        } else {
          globalState.upsertEntity('customers', payload.new);
        }
      }
    )
    .subscribe((status) => {
      console.log(`[Backoffice Realtime] Status: ${status}`);
    });
}

// When the user switches branch, move realtime + heartbeat to the new shop and re-render the view
// Switches saved in Settings decide which pages the menu shows: read them for the shop, and again after a change
window.addEventListener('qs:features-changed', () => {
  refreshNav();
  if (blockingFeature(window.location.hash || '#dashboard') || document.getElementById('app-viewport')?.querySelector('[data-feature-off]')) navigate();
});

// The developers switched Email on or off for this business: redraw the page that is open
window.addEventListener('qs:addons-changed', () => { navigate(); });

window.addEventListener('qs:shop-changed', (e) => {
  loadShopFeatures({ force: true });
  loadShopAddons({ force: true });
  setupGlobalRealtime(e.detail?.shopId);
  try { DeviceTracker.pingHeartbeat(); } catch (err) { /* ignore */ }
  navigate();
});

function tearDownRealtime() {
  if (realtimeChannel && supabase) {
    supabase.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
}

// =========================================================================
// UI Authentication Overlays & Form Switching
// =========================================================================
function showAuthOverlay(visible = true) {
  const authWrapper = document.getElementById('auth-container');
  if (visible) {
    authWrapper.classList.remove('hidden');
  } else {
    authWrapper.classList.add('hidden');
  }
}

function switchAuthView(viewId) {
  const forms = ['form-login', 'form-register', 'form-otp', 'form-forgot', 'form-reset-password'];
  forms.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });

  const active = document.getElementById(viewId);
  if (active) active.classList.remove('hidden');

  const subtitle = document.getElementById('auth-subtitle');
  const title = document.getElementById('auth-title');
  const TEXT = {
    'form-login': ['Welcome back!', 'Sign in to your QuickSell POS account'],
    'form-register': ['Create your account', 'Register your store to get started'],
    'form-otp': ['Verify your email', 'Enter the 8-digit code delivered to your inbox'],
    'form-forgot': ['Forgot password?', 'We will email you a reset code'],
    'form-reset-password': ['New password', 'Enter the code and choose a new password'],
  };
  if (TEXT[viewId]) { title.textContent = TEXT[viewId][0]; subtitle.textContent = TEXT[viewId][1]; }

  if (window.lucide) window.lucide.createIcons();
}

function bindAuthFormTransitions() {
  const regLink = document.getElementById('link-goto-register');
  if (regLink) regLink.onclick = (e) => { e.preventDefault(); switchAuthView('form-register'); };

  const forgotLink = document.getElementById('link-goto-forgot');
  if (forgotLink) forgotLink.onclick = (e) => { e.preventDefault(); switchAuthView('form-forgot'); };

  const login1 = document.getElementById('link-goto-login-1');
  if (login1) login1.onclick = (e) => { e.preventDefault(); switchAuthView('form-login'); };

  const login2 = document.getElementById('link-goto-login-2');
  if (login2) login2.onclick = (e) => { e.preventDefault(); switchAuthView('form-login'); };

  // eye buttons on password fields
  document.querySelectorAll('.auth-form [data-eye]').forEach((b) => {
    b.onclick = () => {
      const input = document.getElementById(b.dataset.eye);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      b.innerHTML = `<i data-lucide="${show ? 'eye' : 'eye-off'}"></i>`;
      if (window.lucide) window.lucide.createIcons({ root: b });
    };
  });
  // dropdowns in the register form use the app's own menu (no phone-style picker)
  enhanceSelects(document.getElementById('form-register'));
  // every other dropdown on the platform (forms, dialogs, tables, settings) gets the same look, now and when it is built later
  autoEnhanceSelects(document.body);

  // "Remember me" keeps only the email address on this device (never the password)
  const remember = document.getElementById('login-remember');
  try {
    const saved = window.localStorage.getItem('qs_remember_email');
    if (saved && remember) {
      remember.checked = true;
      document.getElementById('login-email').value = saved;
    }
  } catch (e) { /* storage blocked */ }

  const cancelOtp = document.getElementById('btn-cancel-otp');
  if (cancelOtp) cancelOtp.onclick = () => { switchAuthView('form-login'); };
}

// =========================================================================
// Authentication Execution
// =========================================================================
function bindAuthActions() {
  const formLogin = document.getElementById('form-login');
  if (formLogin) {
    formLogin.onsubmit = async (e) => {
      e.preventDefault();
      const btn = formLogin.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.textContent = 'Signing in...';

      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;

      try {
        await Auth.signIn(email, password);
        try {
          if (document.getElementById('login-remember')?.checked) window.localStorage.setItem('qs_remember_email', email);
          else window.localStorage.removeItem('qs_remember_email');
        } catch (e) { /* storage blocked */ }
        DeviceTracker.startTracking();
        showAuthOverlay(false);

        const activeShopId = globalState.activeShopId || globalState.profile?.shop_id;
        if (activeShopId) {
          setupGlobalRealtime(activeShopId);
        }
        setupAccessGuard(globalState.user?.id, globalState.accessRole?.id);

        Toast.success('Signed in successfully.');
        navigate();
      } catch (err) {
        Toast.error(err.message || 'Login failed. Verify credentials.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Sign in';
      }
    };
  }

  const formRegister = document.getElementById('form-register');
  if (formRegister) {
    formRegister.onsubmit = async (e) => {
      e.preventDefault();
      const btn = formRegister.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.textContent = 'Dispatching code...';

      const name = document.getElementById('reg-fullname').value.trim();
      const businessName = document.getElementById('reg-business-name').value.trim();
      const businessType = document.getElementById('reg-business-type').value;
      const phone = document.getElementById('reg-phone').value.trim();
      const country = document.getElementById('reg-country').value;
      const email = document.getElementById('reg-email').value.trim();
      const password = document.getElementById('reg-password').value;

      try {
        await Auth.signUp(email, password, name, businessName, businessType, phone, country);
        pendingAuthEmail = email;
        document.getElementById('otp-target-email').textContent = email;
        Toast.success('Verification code dispatched to your inbox.');
        switchAuthView('form-otp');
      } catch (err) {
        Toast.error(err.message || 'Registration failed.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Register Store & Send OTP';
      }
    };
  }

  const formOtp = document.getElementById('form-otp');
  if (formOtp) {
    formOtp.onsubmit = async (e) => {
      e.preventDefault();
      const btn = formOtp.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.textContent = 'Verifying token...';

      const token = document.getElementById('otp-code').value.trim();

      try {
        await Auth.verifySignUpOTP(pendingAuthEmail, token);
        DeviceTracker.startTracking();
        showAuthOverlay(false);

        const activeShopId = globalState.activeShopId || globalState.profile?.shop_id;
        if (activeShopId) {
          setupGlobalRealtime(activeShopId);
        }
        setupAccessGuard(globalState.user?.id, globalState.accessRole?.id);

        Toast.success('Account successfully verified.');
        navigate();
      } catch (err) {
        Toast.error(err.message || 'Invalid or expired OTP token.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Verify Code';
      }
    };
  }

  const formForgot = document.getElementById('form-forgot');
  if (formForgot) {
    formForgot.onsubmit = async (e) => {
      e.preventDefault();
      const email = document.getElementById('forgot-email').value.trim();
      const btn = formForgot.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.textContent = 'Requesting token...';

      try {
        await Auth.requestPasswordReset(email);
        pendingAuthEmail = email;
        Toast.success('Reset code sent to email.');
        switchAuthView('form-reset-password');
      } catch (err) {
        Toast.error(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Send Reset Code';
      }
    };
  }

  const formResetPass = document.getElementById('form-reset-password');
  if (formResetPass) {
    formResetPass.onsubmit = async (e) => {
      e.preventDefault();
      const token = document.getElementById('reset-otp').value.trim();
      const newPassword = document.getElementById('reset-new-password').value;
      const btn = formResetPass.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.textContent = 'Updating credentials...';

      try {
        await Auth.verifyPasswordResetOTP(pendingAuthEmail, token);
        await Auth.updatePassword(newPassword);
        Toast.success('Password updated. Please log in.');
        switchAuthView('form-login');
      } catch (err) {
        Toast.error(err.message || 'Password reset failed.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Set New Password';
      }
    };
  }
}

// =========================================================================
// Profile Drawer & Date Filtering
// =========================================================================
const COUNTRY_DEFAULTS = {
  'Kenya': { code: '+254', currency: 'KES' },
  'Tanzania': { code: '+255', currency: 'TZS' },
  'Uganda': { code: '+256', currency: 'UGX' },
  'Rwanda': { code: '+250', currency: 'RWF' },
  'Nigeria': { code: '+234', currency: 'NGN' },
  'South Africa': { code: '+27', currency: 'ZAR' },
  'United Kingdom': { code: '+44', currency: 'GBP' },
  'United States': { code: '+1', currency: 'USD' },
};

// Currency belongs to the STORE (shared by all staff and devices), so only owners/admins can change it.
function canChangeStoreCurrency() {
  return ['admin', 'owner'].includes(globalState.role);
}

function bindProfileDrawer() {
  const drawer = document.getElementById('drawer-profile');
  const openBtn = document.getElementById('btn-open-profile');
  const closeBtn = document.getElementById('btn-close-profile');
  const form = document.getElementById('form-profile-update');

  if (!drawer || !openBtn) return;

  const el = (id) => document.getElementById(id);

  openBtn.onclick = () => {
    if (!canChangeStoreCurrency()) return; // owner / administrators only
    const canCurrency = canChangeStoreCurrency();
    const storeCurrency = globalState.activeShop?.currency || globalState.preferences?.currency || 'KES';

    if (el('profile-email')) el('profile-email').value = globalState.user?.email || '';
    if (el('profile-fullname')) el('profile-fullname').value = globalState.profile?.full_name || '';
    if (el('profile-country')) el('profile-country').value = globalState.profile?.country || 'Kenya';
    if (el('profile-phone-code')) el('profile-phone-code').value = globalState.profile?.phone_country_code || '+254';
    if (el('profile-phone')) el('profile-phone').value = globalState.profile?.phone || '';
    if (el('profile-timezone')) el('profile-timezone').value = globalState.preferences?.timezone || 'Africa/Nairobi';

    const currencyEl = el('profile-currency');
    if (currencyEl) {
      currencyEl.value = storeCurrency;
      currencyEl.disabled = !canCurrency;
    }
    const hint = el('profile-currency-hint');
    if (hint) {
      hint.textContent = canCurrency
        ? 'Applies to this store for all staff and devices. Existing amounts are NOT converted - only the currency label changes.'
        : 'Set by your store administrator.';
    }

    drawer.classList.remove('hidden');
    if (window.lucide) window.lucide.createIcons({ root: drawer });
  };

  if (closeBtn) {
    closeBtn.onclick = () => drawer.classList.add('hidden');
  }

  // Picking a country fills in its dialing code (and suggests its currency if you may change it)
  const countryEl = el('profile-country');
  if (countryEl) {
    countryEl.onchange = () => {
      const d = COUNTRY_DEFAULTS[countryEl.value];
      if (!d) return;
      if (el('profile-phone-code')) el('profile-phone-code').value = d.code;
      if (canChangeStoreCurrency() && el('profile-currency')) el('profile-currency').value = d.currency;
    };
  }

  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();

      const fullName = el('profile-fullname')?.value.trim() || '';
      const country = el('profile-country')?.value || 'Kenya';
      const phoneCode = (el('profile-phone-code')?.value || '').trim().replace(/\s+/g, '');
      const phone = (el('profile-phone')?.value || '').replace(/[\s-]/g, '');
      const currency = el('profile-currency')?.value || 'KES';
      const timezone = el('profile-timezone')?.value || 'Africa/Nairobi';
      const newPassword = el('profile-new-password')?.value;

      if (!fullName) return Toast.error('Full name is required.');
      if (!/^\+\d{1,4}$/.test(phoneCode)) return Toast.error('Phone country code must look like +254.');
      if (phone && !/^\d{6,15}$/.test(phone)) return Toast.error('Phone number must be 6-15 digits, without the country code.');
      if (!globalState.user?.id) return Toast.error('You are not signed in.');

      // 1) Personal details (RLS lets you edit ONLY your own name, phone and country)
      const { error: profileError } = await supabase
        .from('profiles')
        .update({
          full_name: fullName,
          country,
          phone_country_code: phoneCode,
          phone: phone || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', globalState.user.id);

      if (profileError) {
        Toast.error(profileError.message);
        return;
      }

      if (globalState.profile) {
        globalState.profile.full_name = fullName;
        globalState.profile.country = country;
        globalState.profile.phone_country_code = phoneCode;
        globalState.profile.phone = phone || null;
      }

      // 2) Store currency (saved on the shop, so it is the same everywhere)
      const currentCurrency = globalState.activeShop?.currency || globalState.preferences?.currency || 'KES';
      if (canChangeStoreCurrency() && currency !== currentCurrency) {
        const ok = window.confirm(
          `Change the store currency from ${currentCurrency} to ${currency}?\n\n` +
          'Amounts are NOT converted. Existing prices and past sales keep their numbers; only the currency label changes.'
        );
        if (ok) {
          const { error: shopError } = await supabase
            .from('shops')
            .update({ currency })
            .eq('id', globalState.activeShopId);

          if (shopError) {
            Toast.error(`Details saved, but the currency was not changed: ${shopError.message}`);
            return;
          }
          globalState.updateActiveShop({ currency });
        }
      }

      // 3) Timezone is a per-device display preference
      globalState.updatePreferences({ timezone });

      if (newPassword && newPassword.length >= 8) {
        try {
          await Auth.updatePassword(newPassword);
          Toast.success('Password updated successfully.');
        } catch (err) {
          Toast.error(err.message);
        }
      }

      Toast.success('Profile saved.');
      drawer.classList.add('hidden');
      navigate();
    };
  }
}

// Search icon in the top bar, next to the avatar; Ctrl+K / Cmd+K opens it from anywhere.
function bindGlobalSearch() {
  const btn = document.getElementById('btn-top-search');
  if (btn) btn.onclick = () => openSearchModal();

  document.addEventListener('keydown', (e) => {
    const isCombo = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
    if (!isCombo) return;
    e.preventDefault();
    openSearchModal();
  });
}

function updateTopBarUserMeta(state) {
  refreshNav(state); // user menu (incl. store name) + which sidebar links this role may see
}

function bindGlobalNavActions() {
  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) {
    logoutBtn.onclick = async () => {
      if (await confirmDialog({ title: 'Sign out?', message: 'Are you sure you want to log out of QuickSell POS?', confirmLabel: 'Sign out' })) {
        tearDownRealtime();
        tearDownAccessGuard();
        DeviceTracker.stopTracking();
        await Auth.signOut();
      }
    };
  }
}
