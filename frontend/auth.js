/* Farm Voice account access — local account database, HttpOnly sessions, profile-scoped farm data. */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const API = '/local-api';
  const LEGACY_RECORD_KEYS = [
    'farmvoice_crop_records_v1', 'farmvoice_irrigation_events_v1',
    'farmvoice_watering_cycles_v1', 'farmvoice_pump_tracker_v1',
    'farmvoice_weather_location_v1', 'farmvoice_weather_cache_v1',
    'farmvoice_weather_soil_history_v1'
  ];
  let activeProfile = null;
  let activeTab = 'signin';

  function setFeedback(message, kind = 'error') {
    const node = $('authFeedback');
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('success', kind === 'success');
    node.classList.toggle('error', kind === 'error' && Boolean(message));
  }

  async function request(path, options = {}) {
    let response;
    try {
      response = await fetch(`${API}${path}`, {
        method: options.method || 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: options.body ? { 'Content-Type': 'application/json' } : {},
        body: options.body ? JSON.stringify(options.body) : undefined
      });
    } catch (_) {
      throw new Error('Farm Voice account service is not reachable. Start the application with start_windows.bat and reopen this page.');
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error || `Request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  function normalizeProfile(profile) {
    return {
      id: String(profile.id || ''),
      user_id: String(profile.user_id || ''),
      name: String(profile.name || ''),
      farm_name: String(profile.farm_name || ''),
      email: String(profile.email || ''),
      role: String(profile.role || 'Farm Owner'),
      region: String(profile.region || ''),
      created_at: String(profile.created_at || ''),
      updated_at: String(profile.updated_at || '')
    };
  }

  function applyProfile(profile, emit = true) {
    activeProfile = profile ? normalizeProfile(profile) : null;
    if (!activeProfile) {
      lockApp();
      return;
    }
    document.documentElement.classList.remove('auth-required');
    const gate = $('authGate');
    if (gate) gate.hidden = true;
    const currentProfile = activeProfile;
    const monogram = (currentProfile.name || currentProfile.farm_name || 'FV')
      .split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();
    $('profileMonogram').textContent = monogram || 'FV';
    $('profileName').textContent = currentProfile.farm_name || 'My Farm';
    $('profileRole').textContent = currentProfile.role || 'Farm Owner';
    $('authMenuName').textContent = currentProfile.name;
    $('authMenuEmail').textContent = currentProfile.email;
    $('authMenuFarm').textContent = currentProfile.farm_name;
    $('authMenuRole').textContent = currentProfile.role;
    $('authMenuUserId').textContent = currentProfile.user_id;
    $('authProfileMenu').hidden = true;
    $('appShell')?.removeAttribute('inert');
    $('mobileMainNav')?.removeAttribute('inert');
    document.body.classList.add('farmvoice-authenticated');
    const greeting = $('overviewTitle');
    if (greeting) greeting.innerHTML = `Welcome, <em>${escapeHtml(currentProfile.name.split(/\s+/)[0])}.</em>`;
    if (emit) window.dispatchEvent(new CustomEvent('farmvoice:authenticated', { detail: { profile } }));
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  function lockApp() {
    activeProfile = null;
    document.documentElement.classList.add('auth-required');
    if ($('authGate')) $('authGate').hidden = false;
    $('appShell')?.setAttribute('inert', '');
    $('mobileMainNav')?.setAttribute('inert', '');
    document.body.classList.remove('farmvoice-authenticated');
  }

  function storageKey(key) {
    const owner = activeProfile?.id || 'unassigned';
    return `farmvoice:account:${owner}:${key}`;
  }

  function setAuthTab(tab) {
    activeTab = tab === 'signup' ? 'signup' : 'signin';
    document.querySelectorAll('[data-auth-tab]').forEach(button => {
      const selected = button.dataset.authTab === activeTab;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-selected', String(selected));
    });
    $('signInForm').hidden = activeTab !== 'signin';
    $('signUpForm').hidden = activeTab !== 'signup';
    $('authPanelTitle').textContent = activeTab === 'signup' ? 'Create your farm account' : 'Welcome back to your farm';
    $('authPanelIntro').textContent = activeTab === 'signup'
      ? 'Create a secure account for your farm workspace.'
      : 'Sign in with your account ID or registered email.';
    setFeedback('');
    const target = activeTab === 'signup' ? $('signupName') : $('signinIdentifier');
    window.setTimeout(() => target?.focus({ preventScroll: true }), 20);
  }

  function migrateLegacyRecords(firstAccount) {
    if (!firstAccount || localStorage.getItem('farmvoice_legacy_records_migrated_v1')) return;
    LEGACY_RECORD_KEYS.forEach(key => {
      const previous = localStorage.getItem(key);
      if (previous !== null) {
        localStorage.setItem(storageKey(key), previous);
        localStorage.removeItem(key);
      }
    });
    localStorage.setItem('farmvoice_legacy_records_migrated_v1', '1');
  }

  function setBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      button.dataset.originalText = button.innerHTML;
      button.disabled = true;
      button.textContent = label;
    } else {
      button.disabled = false;
      if (button.dataset.originalText) button.innerHTML = button.dataset.originalText;
      delete button.dataset.originalText;
    }
  }

  function showAccountWelcome(userId) {
    const toast = document.createElement('div');
    toast.className = 'account-welcome-toast';
    toast.innerHTML = `<strong>Farm account created</strong><span>Your User ID: ${escapeHtml(userId)}</span>`;
    document.body.appendChild(toast);
    window.setTimeout(() => toast.remove(), 6500);
  }

  async function signUp(event) {
    event.preventDefault();
    const form = $('signUpForm');
    if (!form.reportValidity()) return;
    const password = $('signupPassword').value;
    if (password !== $('signupConfirm').value) {
      setFeedback('The passwords do not match.');
      return;
    }
    const button = $('createAccountButton');
    setBusy(button, true, 'Creating account…');
    try {
      const result = await request('/auth/signup', {
        method: 'POST', body: {
          full_name: $('signupName').value.trim(),
          farm_name: $('signupFarm').value.trim(),
          email: $('signupEmail').value.trim(),
          role: $('signupRole').value,
          region: $('signupRegion').value.trim(),
          password,
          remember: $('rememberSignup').checked
        }
      });
      applyProfile(result.profile, false);
      migrateLegacyRecords(Boolean(result.first_account));
      const notice = $('accountCreatedNotice');
      if (notice) {
        $('createdUserId').textContent = result.profile.user_id;
        notice.hidden = false;
      }
      setFeedback(`Your account is ready. Your User ID is ${result.profile.user_id}.`, 'success');
      window.dispatchEvent(new CustomEvent('farmvoice:authenticated', { detail: { profile: activeProfile, created: true } }));
      showAccountWelcome(result.profile.user_id);
    } catch (error) {
      setFeedback(error.message || 'Your account could not be created.');
    } finally {
      setBusy(button, false);
    }
  }

  async function signIn(event) {
    event.preventDefault();
    if (!$('signInForm').reportValidity()) return;
    const button = $('signInButton');
    setBusy(button, true, 'Signing in…');
    try {
      const result = await request('/auth/login', {
        method: 'POST', body: {
          identifier: $('signinIdentifier').value.trim(),
          password: $('signinPassword').value,
          remember: $('rememberSignin').checked
        }
      });
      $('signinPassword').value = '';
      applyProfile(result.profile);
      setFeedback('Signed in successfully.', 'success');
    } catch (error) {
      setFeedback(error.message || 'Sign-in could not be completed.');
    } finally {
      setBusy(button, false);
    }
  }

  async function restoreSession() {
    try {
      const result = await request('/auth/session');
      applyProfile(result.profile, false);
    } catch (_) {
      lockApp();
    }
  }

  async function signOut() {
    try { await request('/auth/logout', { method: 'POST', body: {} }); } catch (_) { /* local UI still signs out */ }
    activeProfile = null;
    $('authProfileMenu').hidden = true;
    $('profileChip').setAttribute('aria-expanded', 'false');
    $('signinPassword').value = '';
    $('signupPassword').value = '';
    $('signupConfirm').value = '';
    $('authProfileDialog').close?.();
    $('authPasswordDialog').close?.();
    setAuthTab('signin');
    lockApp();
    window.dispatchEvent(new CustomEvent('farmvoice:signedout'));
  }

  function openProfileDialog() {
    if (!activeProfile) return;
    $('authProfileMenu').hidden = true;
    $('profileChip').setAttribute('aria-expanded', 'false');
    $('editProfileName').value = activeProfile.name;
    $('editProfileFarm').value = activeProfile.farm_name;
    $('editProfileEmail').value = activeProfile.email;
    $('editProfileRole').value = activeProfile.role;
    $('editProfileRegion').value = activeProfile.region;
    $('editProfileUserId').textContent = activeProfile.user_id;
    $('profileEditFeedback').textContent = '';
    $('authProfileDialog').showModal();
    $('editProfileName').focus({ preventScroll: true });
  }

  async function saveProfile(event) {
    event.preventDefault();
    if (!$('profileEditForm').reportValidity()) return;
    const button = $('saveProfileButton');
    setBusy(button, true, 'Saving…');
    try {
      const result = await request('/auth/profile', {
        method: 'POST', body: {
          full_name: $('editProfileName').value.trim(),
          farm_name: $('editProfileFarm').value.trim(),
          email: $('editProfileEmail').value.trim(),
          role: $('editProfileRole').value,
          region: $('editProfileRegion').value.trim()
        }
      });
      applyProfile(result.profile, false);
      $('authProfileDialog').close();
      setFeedback('Profile updated successfully.', 'success');
      window.dispatchEvent(new CustomEvent('farmvoice:profileupdated', { detail: { profile: activeProfile } }));
    } catch (error) {
      $('profileEditFeedback').textContent = error.message;
    } finally {
      setBusy(button, false);
    }
  }

  async function changePassword(event) {
    event.preventDefault();
    if (!$('passwordChangeForm').reportValidity()) return;
    const next = $('newPassword').value;
    if (next !== $('confirmNewPassword').value) {
      $('passwordChangeFeedback').textContent = 'The new passwords do not match.';
      return;
    }
    const button = $('savePasswordButton');
    setBusy(button, true, 'Updating…');
    try {
      const result = await request('/auth/password', {
        method: 'POST', body: { current_password: $('currentPassword').value, new_password: next }
      });
      $('passwordChangeForm').reset();
      $('authPasswordDialog').close();
      setFeedback(result.message || 'Password updated.', 'success');
    } catch (error) {
      $('passwordChangeFeedback').textContent = error.message;
    } finally {
      setBusy(button, false);
    }
  }

  function bind() {
    document.querySelectorAll('[data-auth-tab]').forEach(button => button.addEventListener('click', () => setAuthTab(button.dataset.authTab)));
    $('showSignupLink').addEventListener('click', event => { event.preventDefault(); setAuthTab('signup'); });
    $('showSigninLink').addEventListener('click', event => { event.preventDefault(); setAuthTab('signin'); });
    $('signInForm').addEventListener('submit', signIn);
    $('signUpForm').addEventListener('submit', signUp);
    $('profileChip').addEventListener('click', event => {
      event.stopPropagation();
      $('authProfileMenu').hidden = !$('authProfileMenu').hidden;
      $('profileChip').setAttribute('aria-expanded', String(!$('authProfileMenu').hidden));
    });
    $('profileEditOpen').addEventListener('click', openProfileDialog);
    $('profilePasswordOpen').addEventListener('click', () => {
      $('authProfileMenu').hidden = true;
      $('passwordChangeFeedback').textContent = '';
      $('passwordChangeForm').reset();
      $('authPasswordDialog').showModal();
    });
    $('profileSignOut').addEventListener('click', signOut);
    $('profileEditForm').addEventListener('submit', saveProfile);
    $('passwordChangeForm').addEventListener('submit', changePassword);
    $('closeProfileDialog').addEventListener('click', () => $('authProfileDialog').close());
    $('closePasswordDialog').addEventListener('click', () => $('authPasswordDialog').close());
    $('showSigninAfterCreate').addEventListener('click', () => {
      $('accountCreatedNotice').hidden = true;
      $('signinIdentifier').value = $('createdUserId').textContent;
      setAuthTab('signin');
    });
    document.addEventListener('click', event => {
      if (!event.target.closest('.auth-profile-wrap')) {
        $('authProfileMenu').hidden = true;
        $('profileChip').setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        $('authProfileMenu').hidden = true;
        $('profileChip').setAttribute('aria-expanded', 'false');
      }
    });
  }

  lockApp();
  bind();
  setAuthTab('signin');
  const ready = restoreSession();

  window.FarmVoiceAuth = {
    ready,
    getSession: () => activeProfile ? { profile: { ...activeProfile } } : null,
    storageKey,
    signOut,
    request
  };
})();
