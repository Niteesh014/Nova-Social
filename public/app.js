const state = {
  token: localStorage.getItem('pulse_token') || null,
  me: null,
  mode: 'smart',
  pendingComposeImage: null,
  replyTarget: null,
  editTarget: null,
  threadItems: [],
};

// ---- Appearance themes ----
// 15 total, all selectable from Settings > Appearance (the old quick
// light/dark toggle in the rail has been removed — theme picking now lives
// only in Settings, so there's one obvious place to change it instead of two
// controls that could disagree).
const THEMES = [
  { id: 'dark', label: 'Supernova', swatch: 'linear-gradient(135deg, #0b0c10, #7c5cff)' },
  { id: 'light', label: 'Daylight', swatch: 'linear-gradient(135deg, #ffffff, #6d3ff2)' },
  { id: 'midnight', label: 'Midnight', swatch: 'linear-gradient(135deg, #06080f, #4f7cff)' },
  { id: 'aurora', label: 'Aurora', swatch: 'linear-gradient(135deg, #061512, #2dd4a7)' },
  { id: 'sunset', label: 'Sunset', swatch: 'linear-gradient(135deg, #180a12, #ff6b4a)' },
  { id: 'blackhole', label: 'Blackhole', swatch: 'linear-gradient(135deg, #14101f, #7c3aed)' },
  { id: 'solarflare', label: 'Solar Flare', swatch: 'linear-gradient(135deg, #1a0a05, #f97316 60%, #facc15)' },
  { id: 'deepspace', label: 'Deep Space', swatch: 'linear-gradient(135deg, #070b1a, #4338ca 60%, #60a5fa)' },
  { id: 'martian', label: 'Martian Dust', swatch: 'linear-gradient(135deg, #1a0d05, #c2410c 60%, #fb923c)' },
  { id: 'lunar', label: 'Lunar Silver', swatch: 'linear-gradient(135deg, #e2e8f0, #64748b)' },
  { id: 'galaxyswirl', label: 'Galaxy Swirl', swatch: 'linear-gradient(135deg, #120a1a, #a855f7 55%, #ec4899)' },
  { id: 'ionstorm', label: 'Ion Storm', swatch: 'linear-gradient(135deg, #04141a, #0ea5e9 60%, #22d3ee)' },
  { id: 'cosmicdust', label: 'Cosmic Dust', swatch: 'linear-gradient(135deg, #1a0512, #be185d 60%, #f0abfc)' },
  { id: 'voidmono', label: 'Void Mono', swatch: 'linear-gradient(135deg, #141416, #e4e4e7)' },
  { id: 'obsidiangold', label: 'Obsidian Gold', swatch: 'linear-gradient(135deg, #0d0b06, #d4af37 65%, #f5d576)' },
];
const THEME_IDS = THEMES.map((t) => t.id);

function applyColorMode(mode) {
  document.documentElement.dataset.mode = mode;
}
function initColorMode() {
  let saved = null;
  try { saved = localStorage.getItem('pulse_color_mode'); } catch (e) { /* ignore */ }
  const mode = THEME_IDS.includes(saved) ? saved : 'dark';
  applyColorMode(mode);
}
// Applies a theme immediately (so it never waits on a network round trip)
// and, unless told not to, persists it to the account so it follows the
// user across devices. persist:false is used when we're merely applying
// what the server just told us, to avoid re-PATCHing the value right back.
function setColorMode(next, { persist = true } = {}) {
  applyColorMode(next);
  try { localStorage.setItem('pulse_color_mode', next); } catch (e) { /* ignore */ }
  renderThemePicker(next);
  if (persist && state.me) {
    api('/users/me/settings', { method: 'PATCH', body: JSON.stringify({ theme: next }) }).catch(() => {});
  }
}
function renderThemePicker(activeId) {
  const grid = $('#settings-theme-grid');
  if (!grid) return;
  grid.innerHTML = '';
  const active = THEMES.find((t) => t.id === activeId) || THEMES[0];
  const currentLabel = $('#settings-theme-current');
  if (currentLabel) currentLabel.textContent = active.label;
  THEMES.forEach((t) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `theme-swatch-btn${t.id === activeId ? ' selected' : ''}`;
    btn.title = t.label;
    btn.setAttribute('aria-label', t.label);
    btn.innerHTML = `<span class="theme-swatch" style="background:${t.swatch}"></span><span class="theme-swatch-check"><svg class="icon"><use href="#i-tick-one"/></svg></span>`;
    btn.addEventListener('click', () => setColorMode(t.id));
    grid.appendChild(btn);
  });
}

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Copyright year in the login page and app sidebar footers -- computed
// instead of hardcoded so it doesn't need a manual edit every January.
document.querySelectorAll('#auth-footer-year, #rail-footer-year').forEach((el) => {
  el.textContent = new Date().getFullYear();
});

// ---- In-app modal (replaces native confirm()/prompt()) + toasts (replaces alert()) ----
// The browser's own confirm()/prompt()/alert() render as an ugly gray OS
// dialog that clashes with the rest of the UI, and — worse — they block
// the JS event loop entirely while open, which can desync anything on a
// timer (polling intervals, etc.) waiting behind them. These do neither.
let uiModalResolve = null;
function closeUiModal(result) {
  $('#ui-modal-backdrop').classList.add('hidden');
  const resolve = uiModalResolve;
  uiModalResolve = null;
  if (resolve) resolve(result);
}
// Cancelling resolves false for a confirm dialog, null for a prompt —
// matching what the native confirm()/prompt() this replaces used to return,
// so every call site's existing `if (!x) return` / `if (x === null) return`
// keeps working unchanged.
function cancelValue() { return $('#ui-modal-input-row').classList.contains('hidden') ? false : null; }
$('#ui-modal-backdrop').addEventListener('click', (e) => {
  if (e.target.id === 'ui-modal-backdrop') closeUiModal(cancelValue());
});
$('#ui-modal-cancel').addEventListener('click', () => closeUiModal(cancelValue()));
$('#ui-modal-confirm').addEventListener('click', () => {
  const row = $('#ui-modal-input-row');
  closeUiModal(row.classList.contains('hidden') ? true : $('#ui-modal-input').value);
});
document.addEventListener('keydown', (e) => {
  if ($('#ui-modal-backdrop').classList.contains('hidden')) return;
  if (e.key === 'Enter' && document.activeElement === $('#ui-modal-input')) { e.preventDefault(); $('#ui-modal-confirm').click(); }
  if (e.key === 'Escape') { e.preventDefault(); closeUiModal(cancelValue()); }
});

// opts.hideCancel is for a read-only info dialog (nothing to cancel out of —
// just the one "Close" action), e.g. the DM message-info panel.
function uiConfirm(message, opts = {}) {
  return new Promise((resolve) => {
    uiModalResolve = resolve;
    $('#ui-modal-title').textContent = opts.title || 'Are you sure?';
    $('#ui-modal-message').textContent = message;
    $('#ui-modal-input-row').classList.add('hidden');
    $('#ui-modal-emoji-btn').classList.add('hidden');
    $('#ui-modal-cancel').classList.toggle('hidden', !!opts.hideCancel);
    const confirmBtn = $('#ui-modal-confirm');
    confirmBtn.textContent = opts.confirmLabel || 'Confirm';
    confirmBtn.classList.toggle('danger-btn', !!opts.danger);
    $('#ui-modal-backdrop').classList.remove('hidden');
  });
}

// opts.allowEmoji shows an emoji-picker trigger (with the same search box
// as everywhere else) next to the input — used for free-text fields like a
// nickname, not for something like a password confirmation.
function uiPrompt(message, defaultValue = '', opts = {}) {
  return new Promise((resolve) => {
    uiModalResolve = resolve;
    $('#ui-modal-title').textContent = message;
    $('#ui-modal-message').textContent = '';
    const input = $('#ui-modal-input');
    $('#ui-modal-input-row').classList.remove('hidden');
    input.value = defaultValue || '';
    $('#ui-modal-emoji-btn').classList.toggle('hidden', !opts.allowEmoji);
    $('#ui-modal-cancel').classList.remove('hidden');
    const confirmBtn = $('#ui-modal-confirm');
    confirmBtn.textContent = 'Save';
    confirmBtn.classList.remove('danger-btn');
    $('#ui-modal-backdrop').classList.remove('hidden');
    setTimeout(() => input.focus(), 30);
  });
}

// ---- Set-nickname modal ----
// Used to reuse the generic uiPrompt() confirm/prompt dialog, which made it
// look visually out of place next to the app's actual modals (Edit profile,
// People, Share contact, …). This is a real modal in that same style —
// still resolves like uiPrompt did (the trimmed string, '' to clear, or
// null if cancelled) so both call sites barely changed.
let nicknameModalResolve = null;
function closeNicknameModal(result) {
  $('#nickname-modal').classList.add('hidden');
  const resolve = nicknameModalResolve;
  nicknameModalResolve = null;
  if (resolve) resolve(result);
}
function openNicknameModal(displayName, currentValue) {
  return new Promise((resolve) => {
    nicknameModalResolve = resolve;
    $('#nickname-modal-hint').textContent = `Only visible to you — ${displayName} won't see it.`;
    const input = $('#nickname-modal-input');
    input.value = currentValue || '';
    $('#nickname-modal').classList.remove('hidden');
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}
$('#nickname-modal-close-x').addEventListener('click', () => closeNicknameModal(null));
$('#nickname-modal').addEventListener('click', (e) => { if (e.target.id === 'nickname-modal') closeNicknameModal(null); });
$('#nickname-modal-clear').addEventListener('click', () => closeNicknameModal(''));
$('#nickname-modal-save').addEventListener('click', () => closeNicknameModal($('#nickname-modal-input').value));
$('#nickname-modal-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); closeNicknameModal($('#nickname-modal-input').value); }
  if (e.key === 'Escape') { e.preventDefault(); closeNicknameModal(null); }
});
attachEmojiButton($('#nickname-modal-emoji-btn'), $('#nickname-modal-input'));

function showToast(message, type = 'error') {
  const container = $('#toast-container');
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 250);
  }, 4000);
}

// A request that never resolves (dead/hung server) used to leave whatever
// triggered it — a spinner, a disabled button, a whole page render — stuck
// forever with no way out short of the user guessing to restart the server.
// Every request now gives up after REQUEST_TIMEOUT_MS and throws a clear
// error instead, so the UI can show "something went wrong" and stay usable.
const REQUEST_TIMEOUT_MS = 15000;

function withTimeout(signal, ms = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  if (signal) signal.addEventListener('abort', () => controller.abort());
  return { controller, clear: () => clearTimeout(timer) };
}

// File uploads (photos, story clips) travel over whatever connection is
// serving the app — often a public tunnel, not instant localhost — so they
// get a much longer allowance than a normal JSON API call before we give up
// and tell the user something's wrong.
const UPLOAD_TIMEOUT_MS = 60000;

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const { controller, clear } = withTimeout(opts.signal);
  let res;
  try {
    res = await fetch(`/api${path}`, { ...opts, headers, signal: controller.signal });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The server took too long to respond. It may be down — check that it is still running and try again.');
    throw new Error('Could not reach the server. Check that it is still running and try again.');
  } finally {
    clear();
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Downscales/re-encodes an oversized image client-side so uploads land
// well under the server's size limit instead of bouncing with a "file too
// large" error. GIFs are passed through untouched — a canvas can only ever
// capture one frame, which would silently kill the animation.
const UPLOAD_MAX_BYTES = 4.5 * 1024 * 1024;
const UPLOAD_MAX_DIM = 1920;

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('could not read image'));
    };
    img.src = url;
  });
}

async function compressImageFile(file) {
  const isGif = file.type === 'image/gif' || /\.gif$/i.test(file.name || '');
  if (isGif || file.size <= UPLOAD_MAX_BYTES) return file;
  try {
    const { img, url } = await loadImageFromFile(file);
    let { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h) {
      URL.revokeObjectURL(url);
      return file;
    }
    const longest = Math.max(w, h);
    if (longest > UPLOAD_MAX_DIM) {
      const scale = UPLOAD_MAX_DIM / longest;
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);

    let quality = 0.9;
    let blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    while (blob && blob.size > UPLOAD_MAX_BYTES && quality > 0.4) {
      quality -= 0.15;
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    }
    if (!blob) return file;
    const newName = (file.name || 'image').replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], newName, { type: 'image/jpeg' });
  } catch (e) {
    // If anything about the compression path fails, fall back to the
    // original file and let the server's own validation have the final say.
    return file;
  }
}

async function uploadFile(file) {
  let toSend = file;
  if (file && file.type && file.type.startsWith('image/')) {
    toSend = await compressImageFile(file);
  }
  const form = new FormData();
  form.append('file', toSend);
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const { controller, clear } = withTimeout(undefined, UPLOAD_TIMEOUT_MS);
  let res;
  try {
    res = await fetch('/api/uploads', { method: 'POST', headers, body: form, signal: controller.signal });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The upload timed out. Check that the server is still running and try again.');
    throw new Error('Could not reach the server. Check that it is still running and try again.');
  } finally {
    clear();
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'upload failed');
  return data.url;
}

// ---- Crop-before-send ----
// A lightweight crop step shown before any photo is uploaded (DM photos,
// post photos). Drag the box, drag its corners to resize, then either
// crop or send the original as-is. Resolves with a File (cropped or
// original) — never rejects, "Use original" and the close button both
// just resolve with the source file.
function openCropModal(file) {
  return new Promise((resolve) => {
    const overlay = $('#crop-overlay');
    const img = $('#crop-image');
    const stage = $('#crop-stage');
    const box = $('#crop-box');
    let url = URL.createObjectURL(file);
    img.src = url;
    overlay.classList.remove('hidden');

    let finished = false;
    function finish(resultFile) {
      if (finished) return;
      finished = true;
      overlay.classList.add('hidden');
      URL.revokeObjectURL(url);
      cleanup();
      resolve(resultFile);
    }

    // Rotating redraws the CURRENTLY displayed image (already-rotated or
    // not) onto a swapped-dimension canvas and swaps it in as the new
    // source — the crop math below only ever looks at img.naturalWidth/
    // Height and its rendered box, so it needs no changes to understand a
    // rotated image.
    let rotating = false;
    function rotateBy(degrees) {
      if (rotating) return;
      rotating = true;
      const rad = (degrees * Math.PI) / 180;
      const swap = ((degrees % 180) + 180) % 180 !== 0;
      const canvas = document.createElement('canvas');
      canvas.width = swap ? img.naturalHeight : img.naturalWidth;
      canvas.height = swap ? img.naturalWidth : img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(rad);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      canvas.toBlob((blob) => {
        rotating = false;
        if (!blob) return;
        const oldUrl = url;
        url = URL.createObjectURL(blob);
        img.src = url;
        URL.revokeObjectURL(oldUrl);
      }, 'image/jpeg', 0.95);
    }
    function onRotateLeft() { rotateBy(-90); }
    function onRotateRight() { rotateBy(90); }

    function resetBox() {
      const w = stage.clientWidth, h = stage.clientHeight;
      const size = Math.min(w, h) * 0.8;
      box.style.left = `${(w - size) / 2}px`;
      box.style.top = `${(h - size) / 2}px`;
      box.style.width = `${size}px`;
      box.style.height = `${size}px`;
    }
    img.onload = resetBox;

    let drag = null; // { mode: 'move'|handle, startX, startY, startBox }
    function boxRect() {
      return { left: parseFloat(box.style.left), top: parseFloat(box.style.top), width: parseFloat(box.style.width), height: parseFloat(box.style.height) };
    }
    function applyRect(r) {
      const stageW = stage.clientWidth, stageH = stage.clientHeight;
      r.width = Math.max(30, Math.min(r.width, stageW));
      r.height = Math.max(30, Math.min(r.height, stageH));
      r.left = Math.max(0, Math.min(r.left, stageW - r.width));
      r.top = Math.max(0, Math.min(r.top, stageH - r.height));
      box.style.left = `${r.left}px`;
      box.style.top = `${r.top}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
    }
    function onPointerDown(mode) {
      return (e) => {
        e.preventDefault();
        drag = { mode, startX: e.clientX, startY: e.clientY, startBox: boxRect() };
      };
    }
    function onPointerMove(e) {
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      const r = { ...drag.startBox };
      if (drag.mode === 'move') {
        r.left += dx; r.top += dy;
      } else if (drag.mode === 'se') {
        r.width += dx; r.height += dy;
      } else if (drag.mode === 'ne') {
        r.width += dx; r.height -= dy; r.top += dy;
      } else if (drag.mode === 'sw') {
        r.width -= dx; r.height += dy; r.left += dx;
      } else if (drag.mode === 'nw') {
        r.width -= dx; r.height -= dy; r.left += dx; r.top += dy;
      }
      applyRect(r);
    }
    function onPointerUp() { drag = null; }

    box.querySelectorAll('.crop-handle').forEach((h) => {
      h.addEventListener('pointerdown', onPointerDown(h.dataset.handle));
    });
    box.addEventListener('pointerdown', (e) => {
      if (e.target.classList.contains('crop-handle')) return;
      onPointerDown('move')(e);
    });
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    function cleanup() {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      img.onload = null;
      applyBtn.removeEventListener('click', onApply);
      skipBtn.removeEventListener('click', onSkip);
      closeBtn.removeEventListener('click', onSkip);
      rotateLeftBtn.removeEventListener('click', onRotateLeft);
      rotateRightBtn.removeEventListener('click', onRotateRight);
    }

    function onApply() {
      const stageRect = stage.getBoundingClientRect();
      const imgRect = img.getBoundingClientRect();
      const r = boxRect();
      // Map the on-screen crop box to the image's natural pixel space.
      const scaleX = img.naturalWidth / imgRect.width;
      const scaleY = img.naturalHeight / imgRect.height;
      const offsetX = imgRect.left - stageRect.left;
      const offsetY = imgRect.top - stageRect.top;
      const sx = Math.max(0, (r.left - offsetX) * scaleX);
      const sy = Math.max(0, (r.top - offsetY) * scaleY);
      const sw = Math.min(img.naturalWidth - sx, r.width * scaleX);
      const sh = Math.min(img.naturalHeight - sy, r.height * scaleY);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sw));
      canvas.height = Math.max(1, Math.round(sh));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        if (!blob) return finish(file);
        finish(new File([blob], file.name || 'photo.jpg', { type: 'image/jpeg' }));
      }, 'image/jpeg', 0.92);
    }
    function onSkip() { finish(file); }

    const applyBtn = $('#crop-apply-btn');
    const skipBtn = $('#crop-skip-btn');
    const closeBtn = $('#crop-close-x');
    const rotateLeftBtn = $('#crop-rotate-left-btn');
    const rotateRightBtn = $('#crop-rotate-right-btn');
    applyBtn.addEventListener('click', onApply);
    skipBtn.addEventListener('click', onSkip);
    closeBtn.addEventListener('click', onSkip);
    rotateLeftBtn.addEventListener('click', onRotateLeft);
    rotateRightBtn.addEventListener('click', onRotateRight);
  });
}

// ---- Avatars ----
function initials(name) {
  if (!name) return '?';
  return name.trim().charAt(0).toUpperCase();
}

function paintAvatar(el, user) {
  if (!el || !user) return;
  if (user.avatar_url) {
    el.style.backgroundImage = `url(${user.avatar_url})`;
    el.textContent = '';
  } else {
    el.style.backgroundImage = '';
    el.textContent = initials(user.display_name || user.username);
  }
}

function skeletonRows(n) {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < n; i++) frag.appendChild($('#post-skeleton-template').content.cloneNode(true));
  return frag;
}

// ---- Auth ----
$$('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('.tab-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.tab;
    $('#login-form').classList.toggle('hidden', tab !== 'login');
    $('#signup-form').classList.toggle('hidden', tab !== 'signup');
  });
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    const data = await api('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: $('#login-username').value.trim(),
        password: $('#login-password').value,
      }),
    });
    onAuthed(data);
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

let signupResendCooldownTimer = null;

function setSignupStep(step) {
  $('#signup-step-email').classList.toggle('hidden', step !== 'email');
  $('#signup-step-details').classList.toggle('hidden', step !== 'details');
}

function startSignupResendCooldown(seconds) {
  const btn = $('#signup-resend-btn');
  clearInterval(signupResendCooldownTimer);
  let left = seconds;
  btn.disabled = true;
  btn.textContent = `Resend code (${left}s)`;
  signupResendCooldownTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(signupResendCooldownTimer);
      btn.disabled = false;
      btn.textContent = 'Resend code';
    } else {
      btn.textContent = `Resend code (${left}s)`;
    }
  }, 1000);
}

// Live checklist under a password field (see src/passwordPolicy.js for the
// matching server-side rule this mirrors): shows/hides on focus and ticks
// each rule green as it's satisfied, so a weak password reads as "still
// missing a number" while typing instead of only as a rejection after
// submitting.
function wirePasswordRequirements(inputSel, listSel) {
  const input = $(inputSel);
  const list = $(listSel);
  if (!input || !list) return;
  const rules = {
    length: (v) => v.length >= 8,
    upper: (v) => /[A-Z]/.test(v),
    lower: (v) => /[a-z]/.test(v),
    number: (v) => /\d/.test(v),
    special: (v) => /[^A-Za-z0-9]/.test(v),
  };
  function update() {
    const value = input.value;
    Object.entries(rules).forEach(([rule, test]) => {
      const li = list.querySelector(`[data-rule="${rule}"]`);
      if (li) li.classList.toggle('met', test(value));
    });
  }
  input.addEventListener('input', update);
  input.addEventListener('focus', () => { list.classList.remove('hidden'); update(); });
  input.addEventListener('blur', () => { if (!input.value) list.classList.add('hidden'); });
}
wirePasswordRequirements('#signup-password', '#signup-password-requirements');
wirePasswordRequirements('#settings-new-password', '#settings-password-requirements');

async function requestSignupOtp() {
  $('#signup-error').textContent = '';
  const email = $('#signup-email').value.trim();
  if (!email) {
    $('#signup-error').textContent = 'enter your email first';
    return;
  }
  try {
    await api('/auth/signup/request-otp', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    $('#signup-email-display').textContent = email;
    setSignupStep('details');
    startSignupResendCooldown(60);
  } catch (err) {
    $('#signup-error').textContent = err.message;
  }
}

$('#signup-send-otp-btn').addEventListener('click', requestSignupOtp);
$('#signup-resend-btn').addEventListener('click', requestSignupOtp);

$('#signup-change-email-btn').addEventListener('click', () => {
  $('#signup-error').textContent = '';
  $('#signup-otp').value = '';
  clearInterval(signupResendCooldownTimer);
  setSignupStep('email');
});

// Enter inside the email field should request the code, not submit the form
// (the form's only submit button is the final "Create account" one).
$('#signup-email').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    requestSignupOtp();
  }
});

$('#signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#signup-error').textContent = '';
  if ($('#signup-step-details').classList.contains('hidden')) {
    requestSignupOtp();
    return;
  }
  try {
    const data = await api('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: $('#signup-email').value.trim(),
        otp: $('#signup-otp').value.trim(),
        username: $('#signup-username').value.trim(),
        display_name: $('#signup-display').value.trim(),
        password: $('#signup-password').value,
      }),
    });
    onAuthed(data);
  } catch (err) {
    $('#signup-error').textContent = err.message;
  }
});

function logout() {
  disconnectSocket();
  localStorage.removeItem('pulse_token');
  state.token = null;
  state.me = null;
  $('#app-screen').classList.add('hidden');
  $('#auth-screen').classList.remove('hidden');
}
$('#logout-btn').addEventListener('click', logout);

function onAuthed(data) {
  state.token = data.token;
  localStorage.setItem('pulse_token', data.token);
  showApp();
}

// "Sign in with Google" -- the button itself is drawn and handled entirely
// by Google's own script (loaded in index.html), which is what produces the
// signed token below; we never see or touch the person's Google password.
// This is just the client id from the Nova project in Google Cloud Console
// -- it identifies *our app* to Google and isn't a secret (unlike the
// client secret, which never goes in frontend code).
const GOOGLE_CLIENT_ID = '791613425684-ctdkr7iu1doa05dakph1leqsklf1nleh.apps.googleusercontent.com';

async function handleGoogleCredential(response) {
  $('#login-error').textContent = '';
  $('#signup-error').textContent = '';
  try {
    const data = await api('/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential: response.credential }),
    });
    onAuthed(data);
  } catch (err) {
    const msg = err.message || 'Google sign-in failed, try again';
    $('#login-error').textContent = msg;
    $('#signup-error').textContent = msg;
  }
}

function renderGoogleButton() {
  const btn = $('#google-signin-btn');
  if (!btn) return;
  google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    callback: handleGoogleCredential,
  });
  google.accounts.id.renderButton(btn, {
    type: 'standard',
    theme: 'filled_black',
    size: 'large',
    shape: 'pill',
    width: 336,
    text: 'continue_with',
  });
}

// google.accounts is injected by the https://accounts.google.com/gsi/client
// script tag in index.html, which loads with async+defer -- meaning it can
// (and often does) finish loading AFTER this file has already run its
// startup code below. Calling this once at startup and giving up if Google
// wasn't ready yet was a race: on a real connection the button would just
// silently never appear. Instead, poll briefly until it shows up. If it
// genuinely never loads (offline, blocked, ad-blocker) we stop trying after
// a few seconds so this can never hang forever -- the normal username/
// password login below is unaffected either way.
function initGoogleSignIn() {
  let attempts = 0;
  const tryInit = () => {
    if (window.google && google.accounts && google.accounts.id) {
      renderGoogleButton();
      return;
    }
    attempts += 1;
    if (attempts < 40) setTimeout(tryInit, 250); // up to ~10s
  };
  tryInit();
}

async function showApp() {
  state.me = await api('/users/me');
  $('#auth-screen').classList.add('hidden');
  $('#app-screen').classList.remove('hidden');
  paintAvatar($('#me-avatar'), state.me);
  paintAvatar($('#composer-avatar'), state.me);
  $('#me-name').textContent = state.me.display_name;
  $('#rail-profile-link').href = `#/u/${state.me.username}`;
  connectSocket();
  loadNotifications();
  loadSuggestedPeople();
  loadCommsUnreadCount();
  // Applies the account's saved theme (e.g. picked on another device)
  // without blocking boot — initColorMode() already painted instantly
  // from the local cache, this just reconciles it.
  api('/users/me/settings').then((s) => setColorMode(s.theme || 'dark', { persist: false })).catch(() => {});
  window.addEventListener('hashchange', renderRoute);
  renderRoute();
}

// ---- Routing ----
function parseHash() {
  const hash = location.hash || '#/';
  const profileMatch = hash.match(/^#\/u\/([^/]+)$/);
  if (profileMatch) return { name: 'profile', username: decodeURIComponent(profileMatch[1]) };
  const dmMatch = hash.match(/^#\/messages\/([^/]+)$/);
  if (dmMatch) return { name: 'messages', username: decodeURIComponent(dmMatch[1]) };
  if (hash === '#/messages') return { name: 'messages', username: null };
  // A notification for a like/comment deep-links here instead of just to
  // the actor's profile, so tapping it jumps straight to the post the
  // event actually happened on (and opens its comments, for a comment
  // notification) rather than leaving you to go hunt for it.
  const postMatch = hash.match(/^#\/post\/(\d+)(\/comments)?$/);
  if (postMatch) return { name: 'feed', focusPostId: Number(postMatch[1]), openComments: !!postMatch[2] };
  if (hash === '#/settings') return { name: 'settings' };
  return { name: 'feed' };
}

function renderRoute() {
  closeOverlays();
  stopMusicPreview();
  const route = parseHash();
  $('.rail-item[data-nav="home"]').classList.toggle('active', route.name === 'feed');
  $('.rail-item[data-nav="messages"]').classList.toggle('active', route.name === 'messages');
  $('.rail-item[data-nav="settings"]').classList.toggle('active', route.name === 'settings');
  $('#view-feed').classList.toggle('hidden', route.name !== 'feed');
  $('#view-profile').classList.toggle('hidden', route.name !== 'profile');
  $('#view-messages').classList.toggle('hidden', route.name !== 'messages');
  $('#view-settings').classList.toggle('hidden', route.name !== 'settings');
  $('#app-shell').classList.toggle('messages-mode', route.name === 'messages');
  $('#app-shell').classList.toggle('settings-mode', route.name === 'settings');
  if (route.name === 'profile') {
    loadProfile(route.username);
  } else if (route.name === 'messages') {
    loadConversations();
    if (route.username) openThread(route.username);
    else showThreadEmpty();
  } else if (route.name === 'settings') {
    loadSettings();
  } else {
    loadFeed(route.focusPostId, route.openComments);
    loadStoryTray();
  }
}

// Scrolls a just-loaded feed to a specific post and gives it a brief
// highlight so it's obvious which one the notification was about; opens
// its comments too when the notification was for a new comment. If the
// post has scrolled out of the 200-post feed window, says so instead of
// silently doing nothing.
function focusPost(postId, openComments) {
  const el = document.querySelector(`.post[data-post-id="${postId}"]`);
  if (!el) {
    showToast("Couldn't find that post — it may be too old to show here.", 'error');
    return;
  }
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('post-focused');
  setTimeout(() => el.classList.remove('post-focused'), 2200);
  if (openComments) {
    const toggle = el.querySelector('.comment-toggle-btn');
    const panel = el.querySelector('.comments-panel');
    if (toggle && panel && panel.classList.contains('hidden')) toggle.click();
  }
}

function closeOverlays() {
  $('#search-overlay').classList.add('hidden');
  $('#notif-overlay').classList.add('hidden');
}

// ---- Composer ----
$('#compose-body').addEventListener('input', (e) => {
  $('#compose-counter').textContent = 500 - e.target.value.length;
});

$('#compose-image-input').addEventListener('change', async (e) => {
  let file = e.target.files[0];
  if (!file) return;
  try {
    file = await openCropModal(file);
    const url = await uploadFile(file);
    state.pendingComposeImage = url;
    $('#compose-image-img').src = url;
    $('#compose-image-preview').classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
  } finally {
    e.target.value = '';
  }
});

$('#compose-image-remove').addEventListener('click', () => {
  state.pendingComposeImage = null;
  $('#compose-image-preview').classList.add('hidden');
  $('#compose-image-img').src = '';
});

$('#compose-gif-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  toggleGenericGifPicker($('#compose-gif-btn'), (gif) => {
    state.pendingComposeImage = gif.url;
    $('#compose-image-img').src = gif.url;
    $('#compose-image-preview').classList.remove('hidden');
    closeGenericGifPicker();
  });
});

$('#post-btn').addEventListener('click', async () => {
  const body = $('#compose-body').value.trim();
  if (!body) return;
  try {
    await api('/posts', {
      method: 'POST',
      body: JSON.stringify({
        body,
        image_url: state.pendingComposeImage || null,
      }),
    });
    $('#compose-body').value = '';
    $('#compose-counter').textContent = '500';
    $('#compose-image-preview').classList.add('hidden');
    $('#compose-image-img').src = '';
    state.pendingComposeImage = null;
    if (parseHash().name === 'feed') loadFeed();
  } catch (err) {
    showToast(err.message);
  }
});

// ---- Feed rendering ----
async function loadFeed(focusPostId, openComments) {
  const feedEl = $('#feed');
  feedMusicObserver.disconnect();
  stopFeedAudio();
  feedEl.innerHTML = '';
  feedEl.appendChild(skeletonRows(3));
  try {
    const data = await api(`/posts/feed?mode=${state.mode}`);
    feedEl.innerHTML = '';
    if (data.items.length === 0) {
      feedEl.innerHTML = emptyState('i-orbit', 'No signals in this orbit yet — be the first to transmit.');
      return;
    }
    data.items.forEach((item) => feedEl.appendChild(renderPost(item.post, item.explain)));
    if (focusPostId) focusPost(focusPostId, openComments);
  } catch (err) {
    feedEl.innerHTML = emptyState('i-close', err.message);
  }
}

function emptyState(icon, text) {
  return `<div class="empty-state"><svg class="icon"><use href="#${icon}"/></svg><div>${escapeHtml(text)}</div></div>`;
}

function timeAgo(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function renderPost(post, explain) {
  const tpl = $('#post-template').content.cloneNode(true);
  const article = tpl.querySelector('.post');
  article.dataset.postId = post.id;

  const authorLink = tpl.querySelector('.post-author-link');
  authorLink.href = `#/u/${post.author.username}`;
  paintAvatar(tpl.querySelector('.post-avatar'), post.author);
  tpl.querySelector('.post-author').innerHTML = `${escapeHtml(post.author.display_name)} <span class="handle">@${escapeHtml(post.author.username)}</span>`;
  tpl.querySelector('.post-time').textContent = timeAgo(post.created_at);
  tpl.querySelector('.post-body').innerHTML = linkifyMentions(post.body);

  if (post.image_url) {
    const img = tpl.querySelector('.post-image');
    img.src = post.image_url;
    img.classList.remove('hidden');
  }


  const postBodyEl = tpl.querySelector('.post-body');
  if (post.author.username === state.me.username) {
    const kebabWrap = tpl.querySelector('.post-kebab-wrap');
    kebabWrap.classList.remove('hidden');
    const kebabBtn = kebabWrap.querySelector('.post-kebab-btn');
    const postMenu = kebabWrap.querySelector('.post-menu');
    kebabBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const opening = postMenu.classList.contains('hidden');
      closeAllPopovers();
      if (opening) postMenu.classList.remove('hidden');
    });
    postMenu.querySelector('.post-menu-edit').addEventListener('click', async (e) => {
      e.stopPropagation();
      postMenu.classList.add('hidden');
      const next = await uiPrompt('Edit caption', post.body);
      if (next === null) return;
      const val = next.trim();
      if (!val || val === post.body) return;
      try {
        const data = await api(`/posts/${post.id}`, { method: 'PATCH', body: JSON.stringify({ body: val }) });
        post.body = data.body;
        postBodyEl.innerHTML = linkifyMentions(post.body);
      } catch (err) {
        showToast(err.message);
      }
    });
    postMenu.querySelector('.post-menu-delete').addEventListener('click', async (e) => {
      e.stopPropagation();
      postMenu.classList.add('hidden');
      const ok = await uiConfirm('Delete this post? This can\'t be undone.', { confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      try {
        await api(`/posts/${post.id}`, { method: 'DELETE' });
        article.remove();
        showToast('Post deleted', 'success');
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if (post.music_track) {
    const widget = tpl.querySelector('.post-music-widget');
    widget.classList.remove('hidden');
    widget.querySelector('.post-music-title').textContent = post.music_track.title;
    widget.querySelector('.post-music-artist').textContent = post.music_track.artist;
    widget.dataset.trackUrl = post.music_track.url;
    widget.dataset.trimStart = post.music_start || 0;
    widget.dataset.trimEnd = post.music_end != null ? post.music_end : '';
    const muteBtn = widget.querySelector('.post-music-mute-btn');
    updateFeedMuteButton(muteBtn);
    muteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      feedMusicMuted = !feedMusicMuted;
      feedAudio.muted = feedMusicMuted;
      document.querySelectorAll('.post-music-mute-btn').forEach(updateFeedMuteButton);
    });
    feedMusicObserver.observe(widget);
  }

  const likeBtn = tpl.querySelector('.like-btn');
  likeBtn.classList.toggle('liked', post.liked_by_viewer);
  likeBtn.querySelector('.like-count').textContent = post.like_count;
  likeBtn.addEventListener('click', async () => {
    const data = await api(`/posts/${post.id}/like`, { method: 'POST' });
    likeBtn.classList.toggle('liked', data.liked);
    if (data.liked) {
      likeBtn.classList.remove('pop');
      void likeBtn.offsetWidth;
      likeBtn.classList.add('pop');
    }
    const countEl = likeBtn.querySelector('.like-count');
    countEl.textContent = Number(countEl.textContent) + (data.liked ? 1 : -1);
  });

  tpl.querySelector('.comment-count').textContent = post.comment_count;

  const followBtn = tpl.querySelector('.post-actions .follow-btn');
  if (post.author.username === state.me.username) {
    followBtn.classList.add('hidden');
  } else {
    applyFollowState(followBtn, !!post.author.followed_by_viewer);
    wireFollowButton(followBtn, post.author.username);
  }

  const commentToggle = tpl.querySelector('.comment-toggle-btn');
  const commentsPanel = tpl.querySelector('.comments-panel');
  const commentsList = tpl.querySelector('.comments-list');
  const commentForm = tpl.querySelector('.comment-form');
  const commentInput = commentForm.querySelector('.comment-input');
  paintAvatar(commentForm.querySelector('.comment-form-avatar'), state.me);
  let replyTarget = null; // { id, username } — the top-level comment the post owner is replying to

  function renderCommentsList(comments) {
    commentsList.innerHTML = '';
    if (comments.length === 0) {
      commentsList.innerHTML = '<div class="comment" style="color:var(--text-dim)">No replies yet.</div>';
      return;
    }
    const byParent = new Map();
    comments.forEach((c) => {
      const key = c.reply_to_id || 0;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(c);
    });
    (byParent.get(0) || []).forEach((c) => {
      commentsList.appendChild(buildCommentRow(c));
      (byParent.get(c.id) || []).forEach((reply) => commentsList.appendChild(buildCommentRow(reply)));
    });
  }

  function setReplyTarget(target) {
    replyTarget = target;
    const existingBanner = commentsPanel.querySelector('.comment-reply-banner');
    if (existingBanner) existingBanner.remove();
    if (!target) {
      commentInput.placeholder = 'Write a comment…';
      return;
    }
    commentInput.placeholder = `Reply to @${target.username}…`;
    const banner = document.createElement('div');
    banner.className = 'composer-banner comment-reply-banner';
    banner.innerHTML = `<div class="composer-banner-text"><span class="composer-banner-label">Replying to</span><span>@${escapeHtml(target.username)}</span></div><button type="button"><svg class="icon icon-xs"><use href="#i-close"/></svg></button>`;
    banner.querySelector('button').addEventListener('click', () => setReplyTarget(null));
    commentForm.insertAdjacentElement('beforebegin', banner);
    commentInput.focus();
  }

  function buildCommentRow(c) {
    const row = document.createElement('div');
    row.className = 'comment' + (c.reply_to_id ? ' comment-reply' : '');
    row.dataset.commentId = c.id;
    if (c.reply_to_id) row.dataset.replyTo = c.reply_to_id;

    const avatarLink = document.createElement('a');
    avatarLink.href = `#/u/${c.author.username}`;
    avatarLink.className = 'comment-avatar-link';
    const avatarEl = document.createElement('span');
    avatarEl.className = 'avatar avatar-xs comment-avatar';
    paintAvatar(avatarEl, c.author);
    avatarLink.appendChild(avatarEl);
    row.appendChild(avatarLink);

    const contentEl = document.createElement('div');
    contentEl.className = 'comment-content';
    row.appendChild(contentEl);

    const authorEl = document.createElement('a');
    authorEl.href = `#/u/${c.author.username}`;
    authorEl.className = 'comment-author';
    authorEl.textContent = `@${c.author.username}`;
    contentEl.appendChild(authorEl);

    const bodyEl = document.createElement('span');
    bodyEl.className = 'comment-body';
    bodyEl.innerHTML = linkifyMentions(c.body);
    contentEl.appendChild(bodyEl);

    if (c.gif_url) {
      const gifImg = document.createElement('img');
      gifImg.className = 'comment-gif-img';
      gifImg.src = c.gif_url;
      gifImg.alt = 'GIF';
      gifImg.loading = 'lazy';
      gifImg.addEventListener('click', () => openImageViewer(c.gif_url));
      contentEl.appendChild(gifImg);
    }

    if (c.hidden && post.author.id === state.me.id) {
      const hiddenTag = document.createElement('span');
      hiddenTag.className = 'comment-hidden-tag';
      hiddenTag.textContent = 'Only visible to you';
      contentEl.appendChild(hiddenTag);
    }

    const metaEl = document.createElement('div');
    metaEl.className = 'comment-meta-row';

    const timeEl = document.createElement('span');
    timeEl.className = 'comment-time';
    timeEl.textContent = timeAgo(c.created_at) + (c.edited_at ? ' · edited' : '');
    metaEl.appendChild(timeEl);

    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    likeBtn.className = 'comment-like-btn' + (c.liked_by_viewer ? ' liked' : '');
    likeBtn.innerHTML = `<svg class="icon icon-xs"><use href="#i-star"/></svg><span class="comment-like-count">${c.like_count || 0}</span>`;
    likeBtn.addEventListener('click', async () => {
      try {
        const data = await api(`/posts/comments/${c.id}/like`, { method: 'POST' });
        c.liked_by_viewer = data.liked_by_viewer;
        c.like_count = data.like_count;
        likeBtn.classList.toggle('liked', data.liked_by_viewer);
        likeBtn.querySelector('.comment-like-count').textContent = data.like_count;
      } catch (err) {
        showToast(err.message);
      }
    });
    metaEl.appendChild(likeBtn);

    if (c.author.id === state.me.id) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'comment-edit-btn';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => {
        const original = c.body;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'comment-edit-input';
        input.value = original;
        input.maxLength = 300;
        bodyEl.replaceWith(input);
        input.focus();
        input.select();
        let settled = false;
        async function save() {
          if (settled) return;
          settled = true;
          const val = input.value.trim();
          if (!val || val === original) return cancel();
          try {
            const data = await api(`/posts/comments/${c.id}`, { method: 'PATCH', body: JSON.stringify({ body: val }) });
            c.body = data.body;
            c.edited_at = data.edited_at;
            const newBodyEl = document.createElement('span');
            newBodyEl.className = 'comment-body';
            newBodyEl.innerHTML = linkifyMentions(c.body);
            input.replaceWith(newBodyEl);
            timeEl.textContent = timeAgo(c.created_at) + ' · edited';
          } catch (err) {
            showToast(err.message);
            cancelRestore();
          }
        }
        function cancelRestore() {
          const restored = document.createElement('span');
          restored.className = 'comment-body';
          restored.innerHTML = linkifyMentions(original);
          input.replaceWith(restored);
        }
        function cancel() {
          settled = true;
          cancelRestore();
        }
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); save(); }
          if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        });
        input.addEventListener('blur', () => save());
      });
      metaEl.appendChild(editBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'comment-edit-btn comment-delete-btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', async () => {
        const ok = await uiConfirm('Delete this comment?', { confirmLabel: 'Delete', danger: true });
        if (!ok) return;
        try {
          await api(`/posts/comments/${c.id}`, { method: 'DELETE' });
          // The server also cascades any replies the post owner made to this
          // comment (reply_to_id === c.id) — remove those rows too so the
          // count stays accurate.
          const replyRows = commentsList.querySelectorAll(`.comment-reply[data-reply-to="${c.id}"]`);
          const removedCount = 1 + replyRows.length;
          replyRows.forEach((r) => r.remove());
          row.remove();
          const countEl = article.querySelector('.comment-count');
          if (countEl) countEl.textContent = Math.max(0, Number(countEl.textContent) - removedCount);
        } catch (err) {
          showToast(err.message);
        }
      });
      metaEl.appendChild(deleteBtn);
    }

    if (post.author.username === state.me.username && !c.reply_to_id) {
      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'comment-reply-btn';
      replyBtn.textContent = 'Reply';
      replyBtn.addEventListener('click', () => setReplyTarget({ id: c.id, username: c.author.username }));
      metaEl.appendChild(replyBtn);
    }

    contentEl.appendChild(metaEl);
    return row;
  }

  commentToggle.addEventListener('click', async () => {
    commentsPanel.classList.toggle('hidden');
    if (!commentsPanel.classList.contains('hidden') && !commentsPanel.dataset.loaded) {
      const comments = await api(`/posts/${post.id}/comments`);
      renderCommentsList(comments);
      commentsPanel.dataset.loaded = '1';
    }
  });

  attachMentionAutocomplete(commentInput);
  attachEmojiButton(commentForm.querySelector('.comment-emoji-btn'), commentInput);

  let pendingCommentGif = null;
  const commentGifBtn = commentForm.querySelector('.comment-gif-btn');
  const commentGifPreview = tpl.querySelector('.comment-gif-preview');
  const commentGifPreviewImg = commentGifPreview.querySelector('.comment-gif-preview-img');
  commentGifBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleGenericGifPicker(commentGifBtn, (gif) => {
      pendingCommentGif = gif.url;
      commentGifPreviewImg.src = gif.url;
      commentGifPreview.classList.remove('hidden');
      closeGenericGifPicker();
      commentInput.focus();
    });
  });
  commentGifPreview.querySelector('.comment-gif-remove').addEventListener('click', () => {
    pendingCommentGif = null;
    commentGifPreview.classList.add('hidden');
    commentGifPreviewImg.src = '';
  });

  commentForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = commentInput.value.trim();
    if (!body && !pendingCommentGif) return;
    try {
      const payload = { body };
      if (pendingCommentGif) payload.gif_url = pendingCommentGif;
      if (replyTarget) payload.reply_to_id = replyTarget.id;
      const c = await api(`/posts/${post.id}/comments`, { method: 'POST', body: JSON.stringify(payload) });
      commentInput.value = '';
      pendingCommentGif = null;
      commentGifPreview.classList.add('hidden');
      commentGifPreviewImg.src = '';
      const row = buildCommentRow(c);
      if (replyTarget) {
        const parentRow = commentsList.querySelector(`.comment[data-comment-id="${replyTarget.id}"]`);
        if (parentRow) parentRow.insertAdjacentElement('afterend', row);
        else commentsList.appendChild(row);
      } else {
        commentsList.appendChild(row);
      }
      setReplyTarget(null);
      const countEl = article.querySelector('.comment-count');
      if (countEl) countEl.textContent = Number(countEl.textContent) + 1;
    } catch (err) {
      showToast(err.message);
    }
  });

  // Live comments (see the 'post:comment' socket listener in
  // connectSocket() below): appends someone else's new comment into this
  // exact post card's panel the instant it arrives, reusing the same row
  // builder and insertion logic the form submit handler above uses. Skips
  // our own comment (already appended locally the moment we posted it) and
  // anything the panel hasn't been opened/loaded yet -- that just picks up
  // the new comment normally the next time it's opened.
  article._appendLiveComment = (payload) => {
    if (payload.author && state.me && payload.author.id === state.me.id) return;
    if (!commentsPanel.dataset.loaded) return;
    if (commentsList.querySelector(`[data-comment-id="${payload.id}"]`)) return;
    const row = buildCommentRow(payload);
    if (payload.reply_to_id) {
      const parentRow = commentsList.querySelector(`.comment[data-comment-id="${payload.reply_to_id}"]`);
      if (parentRow) parentRow.insertAdjacentElement('afterend', row);
      else commentsList.appendChild(row);
    } else {
      commentsList.appendChild(row);
    }
  };

  return article;
}

function wireFollowButton(btn, username) {
  btn.addEventListener('click', async () => {
    const data = await api(`/users/${username}/follow`, { method: 'POST' });
    applyFollowState(btn, data.following, data.requested);
    loadSuggestedPeople();
  });
}

function applyFollowState(btn, following, requested) {
  btn.textContent = following ? 'Following' : requested ? 'Requested' : 'Follow';
  btn.classList.toggle('following', following);
  btn.classList.toggle('requested', !!requested && !following);
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Turns "hey @alice check this" into escaped HTML with @alice rendered as
// a clickable link to their profile. Used anywhere user-authored text is
// shown (posts, comments, messages) instead of plain textContent, so a
// mention is actually tappable rather than just inert styled text.
const MENTION_DISPLAY_RE = /@([a-zA-Z0-9_]{3,20})\b/g;
function linkifyMentions(text) {
  return escapeHtml(text || '').replace(MENTION_DISPLAY_RE, (full, username) => {
    return `<a href="#/u/${encodeURIComponent(username)}" class="mention-link">@${username}</a>`;
  });
}

// ---- @mention autocomplete (compose, comments, DMs) ----
// One shared dropdown, attached to whichever input last triggered it.
// Typing "@" followed by letters searches /users/search and offers
// matches; picking one (click, Enter, or Tab) splices the full
// "@username " back into that exact input at the right spot.
const mentionState = { active: false, target: null, startIndex: -1, items: [], selectedIndex: 0, requestId: 0 };

function closeMentionDropdown() {
  mentionState.active = false;
  mentionState.target = null;
  $('#mention-dropdown').classList.add('hidden');
}

async function updateMentionDropdown(el) {
  const value = el.value;
  const pos = el.selectionStart;
  const uptoCursor = value.slice(0, pos);
  const match = uptoCursor.match(/(?:^|\s)@([a-zA-Z0-9_]{1,20})$/);
  if (!match) { closeMentionDropdown(); return; }

  const query = match[1];
  const startIndex = pos - query.length - 1; // index of the '@'
  mentionState.target = el;
  mentionState.startIndex = startIndex;
  mentionState.active = true;
  mentionState.selectedIndex = 0;

  const requestId = ++mentionState.requestId;
  try {
    const data = await api(`/users/search?q=${encodeURIComponent(query)}`);
    if (requestId !== mentionState.requestId || mentionState.target !== el) return; // stale response
    mentionState.items = data.items.filter((u) => u.username !== state.me.username).slice(0, 6);
    renderMentionDropdown(el);
  } catch (err) {
    closeMentionDropdown();
  }
}

function renderMentionDropdown(el) {
  const dd = $('#mention-dropdown');
  if (!mentionState.active || mentionState.items.length === 0) { dd.classList.add('hidden'); return; }
  dd.innerHTML = mentionState.items
    .map((u, i) => `
      <div class="mention-option${i === mentionState.selectedIndex ? ' active' : ''}" data-index="${i}">
        <span class="avatar avatar-sm"></span>
        <span>${escapeHtml(u.display_name)} <span class="handle">@${escapeHtml(u.username)}</span></span>
      </div>`)
    .join('');
  $$('.mention-option', dd).forEach((opt, i) => {
    paintAvatar(opt.querySelector('.avatar'), mentionState.items[i]);
    // mousedown (not click) fires before the input's blur, so the
    // selection survives long enough to know where to splice the text.
    opt.addEventListener('mousedown', (e) => { e.preventDefault(); insertMention(mentionState.items[i]); });
  });
  const rect = el.getBoundingClientRect();
  dd.style.left = `${rect.left + window.scrollX}px`;
  dd.style.top = `${rect.bottom + window.scrollY + 4}px`;
  dd.style.width = `${Math.max(220, Math.min(rect.width, 280))}px`;
  dd.classList.remove('hidden');
}

function insertMention(user) {
  const el = mentionState.target;
  if (!el) return;
  const value = el.value;
  const pos = el.selectionStart;
  const before = value.slice(0, mentionState.startIndex);
  const after = value.slice(pos);
  const insertText = `@${user.username} `;
  el.value = before + insertText + after;
  const newPos = before.length + insertText.length;
  el.setSelectionRange(newPos, newPos);
  el.focus();
  closeMentionDropdown();
}

function attachMentionAutocomplete(el) {
  el.addEventListener('input', () => updateMentionDropdown(el));
  el.addEventListener('keydown', (e) => {
    if (!mentionState.active || mentionState.target !== el || mentionState.items.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      mentionState.selectedIndex = (mentionState.selectedIndex + 1) % mentionState.items.length;
      renderMentionDropdown(el);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      mentionState.selectedIndex = (mentionState.selectedIndex - 1 + mentionState.items.length) % mentionState.items.length;
      renderMentionDropdown(el);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      insertMention(mentionState.items[mentionState.selectedIndex]);
    } else if (e.key === 'Escape') {
      closeMentionDropdown();
    }
  });
  el.addEventListener('blur', () => setTimeout(closeMentionDropdown, 150));
}

// ---- Profile page ----
const GENDER_LABELS = { male: 'Male', female: 'Female', non_binary: 'Non-binary', other: 'Other' };
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Formats a 'YYYY-MM-DD' birth_date as "14 Nov" — parses the y/m/d
// components directly (never new Date(str)) so it can't drift a day
// depending on the viewer's local timezone.
function formatBirthDayMonth(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) return null;
  const day = Number(m[3]);
  const month = MONTH_ABBR[Number(m[2]) - 1];
  if (!month) return null;
  return `${day} ${month}`;
}
function renderProfileMeta(user) {
  const parts = [];
  if (user.gender && GENDER_LABELS[user.gender]) parts.push(GENDER_LABELS[user.gender]);
  if (user.birth_weekday) {
    const dayMonth = formatBirthDayMonth(user.birth_date);
    parts.push(dayMonth ? `${dayMonth} · ${user.birth_weekday}` : `Born on a ${user.birth_weekday}`);
  }
  const el = $('#profile-meta-row');
  el.textContent = parts.join(' · ');
  el.classList.toggle('hidden', parts.length === 0);
}

async function loadProfile(username) {
  const postsEl = $('#profile-posts');
  postsEl.innerHTML = '';
  postsEl.appendChild(skeletonRows(2));
  try {
    const [user, postsData] = await Promise.all([
      api(`/users/${username}`),
      api(`/users/${username}/posts`),
    ]);
    state.currentProfileUser = user;

    paintAvatar($('#profile-avatar'), user);
    $('#profile-display-name').textContent = user.display_name;
    $('#profile-username').textContent = `@${user.username}`;
    $('#profile-bio').textContent = user.bio || '';
    $('#profile-bio').classList.toggle('hidden', !user.bio);
    renderProfileMeta(user);
    renderProfileMusicWidget(user);
    $('#profile-follower-count').textContent = user.follower_count;
    $('#profile-following-count').textContent = user.following_count;

    $('#profile-post-count').textContent = user.post_count;
    $('#profile-posts-btn').onclick = () => {
      $('#profile-posts').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const isMe = user.username === state.me.username;
    const editBtn = $('#profile-edit-btn');
    const followBtn = $('#profile-follow-btn');
    const messageBtn = $('#profile-message-btn');
    const moreWrap = $('#profile-more-wrap');
    const blockBtn = $('#profile-block-btn');
    const restrictBtn = $('#profile-restrict-btn');
    const privateNotice = $('#profile-private-notice');
    const blockedNotice = $('#profile-blocked-notice');
    editBtn.classList.toggle('hidden', !isMe);
    followBtn.classList.toggle('hidden', isMe || user.blocked_by_viewer);
    messageBtn.classList.toggle('hidden', isMe || user.blocked_by_viewer);
    moreWrap.classList.toggle('hidden', isMe);
    privateNotice.classList.add('hidden');
    blockedNotice.classList.add('hidden');

    if (!isMe) {
      applyFollowState(followBtn, user.followed_by_viewer, user.request_pending);
      // Tracks whether the viewer is an actual counted follower right now
      // (not just a pending request) -- a private account's "Follow" click
      // returns { following: false, requested: true } for a brand new
      // request, and the exact same { following: false, requested: false }
      // shape for both "cancelled that request" and "actually unfollowed",
      // so the follower count can only be adjusted correctly by comparing
      // against what it was a moment ago, not by reading data.following
      // alone -- otherwise a request/cancel that was never counted as a
      // follower still knocks the count down a (negative) peg.
      let currentlyFollowing = user.followed_by_viewer;
      followBtn.onclick = async () => {
        const data = await api(`/users/${username}/follow`, { method: 'POST' });
        applyFollowState(followBtn, data.following, data.requested);
        if (data.following !== currentlyFollowing) {
          const delta = data.following ? 1 : -1;
          const next = Number($('#profile-follower-count').textContent) + delta;
          $('#profile-follower-count').textContent = Math.max(0, next);
        }
        currentlyFollowing = data.following;
        loadSuggestedPeople();
      };
      messageBtn.onclick = () => { location.hash = `#/messages/${user.username}`; };
      blockBtn.textContent = user.blocked_by_viewer ? 'Unblock' : 'Block';
      blockBtn.onclick = async () => {
        const ok = await uiConfirm(
          user.blocked_by_viewer
            ? `Unblock @${user.username}? They'll be able to see your posts and message you again.`
            : `Block @${user.username}? They won't be able to see your profile, follow you, or message you.`,
          { title: user.blocked_by_viewer ? 'Unblock this account?' : 'Block this account?', confirmLabel: user.blocked_by_viewer ? 'Unblock' : 'Block', danger: !user.blocked_by_viewer }
        );
        if (!ok) return;
        await api(`/users/${username}/block`, { method: 'POST' });
        $('#profile-more-menu').classList.add('hidden');
        loadProfile(username);
      };
      restrictBtn.textContent = user.restricted_by_viewer ? 'Unrestrict' : 'Restrict';
      restrictBtn.onclick = async () => {
        await api(`/users/${username}/restrict`, { method: 'POST' });
        $('#profile-more-menu').classList.add('hidden');
        loadProfile(username);
      };
    }
    editBtn.onclick = () => openEditProfile(user);

    $('#profile-followers-btn').onclick = () => openPeopleModal(username, 'followers');
    $('#profile-following-btn').onclick = () => openPeopleModal(username, 'following');

    feedMusicObserver.disconnect();
    stopFeedAudio();
    postsEl.innerHTML = '';
    if (user.blocked_by_viewer) {
      blockedNotice.classList.remove('hidden');
    } else if (postsData.private) {
      privateNotice.classList.remove('hidden');
    } else if (postsData.items.length === 0) {
      postsEl.innerHTML = emptyState('i-rocket', 'No transmissions launched yet.');
    } else {
      postsData.items.forEach((post) => postsEl.appendChild(renderPost(post, null)));
    }

    if (!user.blocked_by_viewer) loadProfileHighlights(username, isMe);
    else $('#profile-highlights').innerHTML = '';
  } catch (err) {
    postsEl.innerHTML = emptyState('i-close', err.message);
  }
}

$('#profile-more-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const menu = $('#profile-more-menu');
  const opening = menu.classList.contains('hidden');
  closeAllPopovers();
  if (opening) menu.classList.remove('hidden');
});

// ---- Edit profile modal ----
let editAvatarUrl = null;

// A native <select>/<input type="date"> pops up the browser's/OS's own
// widget when opened, which can't be restyled — this builds an
// app-styled stand-in instead (same look as every other .dropdown-menu
// popover) that keeps a hidden <input> in sync with the given id, so the
// rest of the code (openEditProfile, the save handler) can keep reading
// and writing #edit-gender / #edit-birth-date exactly as before.
function initCustomSelect(rootSelector, { options, placeholder, hiddenInputId, onChange, menuMinWidth }) {
  const root = $(rootSelector);
  const btn = root.querySelector('.custom-select-btn');
  const label = root.querySelector('.custom-select-label');
  const menu = root.querySelector('.custom-select-menu');
  const hiddenInput = hiddenInputId ? document.getElementById(hiddenInputId) : null;
  let currentValue = '';

  // The Edit profile modal scrolls (overflow-y: auto), which — per the CSS
  // overflow spec — makes it clip horizontal overflow too, so a popover
  // nested inside it gets cut off at the modal's edge (that's what showed
  // up for the Year list, sitting near the modal's right side). Moving the
  // menu out to be a direct child of <body> and positioning it with
  // `fixed` coordinates, computed from the button's own position each time
  // it opens, sidesteps that clipping entirely — same trick a native
  // <select>'s own dropdown uses.
  document.body.appendChild(menu);
  menu.style.position = 'fixed';
  menu.style.minWidth = `${menuMinWidth || 170}px`;
  // Set inline, not just via the .custom-select-menu CSS rule — .dropdown-
  // menu's own z-index:20 rule comes later in the stylesheet and would
  // otherwise win the cascade (same specificity, later wins), which left
  // this stuck behind .modal-overlay's z-index:100 and made it unclickable
  // despite being visible.
  menu.style.zIndex = '150';

  menu.innerHTML = '';
  options.forEach((opt) => {
    const optBtn = document.createElement('button');
    optBtn.type = 'button';
    optBtn.dataset.value = opt.value;
    optBtn.textContent = opt.label;
    optBtn.addEventListener('click', () => applyValue(opt.value, true));
    menu.appendChild(optBtn);
  });

  function applyValue(value, fromUser) {
    currentValue = value;
    if (hiddenInput) hiddenInput.value = value;
    const opt = options.find((o) => o.value === value);
    label.textContent = opt && opt.value ? opt.label : placeholder;
    label.classList.toggle('placeholder', !(opt && opt.value));
    menu.querySelectorAll('button').forEach((b) => b.classList.toggle('selected', b.dataset.value === value));
    if (fromUser) {
      closeAllPopovers();
      if (onChange) onChange(value);
    }
  }
  applyValue('', false);

  function positionMenu() {
    const rect = btn.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, menuMinWidth || 170);
    let left = rect.left;
    if (left + menuWidth > window.innerWidth - 8) left = Math.max(8, window.innerWidth - menuWidth - 8);
    menu.style.left = `${left}px`;
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.width = `${menuWidth}px`;
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = menu.classList.contains('hidden');
    closeAllPopovers(opening ? menu : undefined);
    if (opening) positionMenu();
    menu.classList.toggle('hidden', !opening);
    root.classList.toggle('open', opening);
  });
  // closeAllPopovers hides every .dropdown-menu indiscriminately, which
  // includes this one — undo the "open" chevron/border state to match.
  const observer = new MutationObserver(() => {
    if (menu.classList.contains('hidden')) root.classList.remove('open');
  });
  observer.observe(menu, { attributes: true, attributeFilter: ['class'] });

  return { setValue: (value) => applyValue(value, false), getValue: () => currentValue };
}

const GENDER_OPTIONS = [
  { value: '', label: 'Prefer not to say' },
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'non_binary', label: 'Non-binary' },
  { value: 'other', label: 'Other' },
];
const genderSelect = initCustomSelect('[data-select-root="gender"]', {
  options: GENDER_OPTIONS,
  placeholder: 'Prefer not to say',
  hiddenInputId: 'edit-gender',
  menuMinWidth: 200,
});

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BIRTH_DAY_OPTIONS = [{ value: '', label: 'Day' }, ...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1).padStart(2, '0'), label: String(i + 1) }))];
const BIRTH_MONTH_OPTIONS = [{ value: '', label: 'Month' }, ...MONTH_NAMES.map((m, i) => ({ value: String(i + 1).padStart(2, '0'), label: m }))];
const currentYearForBirth = new Date().getFullYear();
const BIRTH_YEAR_OPTIONS = [
  { value: '', label: 'Year' },
  ...Array.from({ length: 100 }, (_, i) => currentYearForBirth - i).map((y) => ({ value: String(y), label: String(y) })),
];

function updateBirthDateHidden() {
  const d = birthDaySelect.getValue(), m = birthMonthSelect.getValue(), y = birthYearSelect.getValue();
  $('#edit-birth-date').value = d && m && y ? `${y}-${m}-${d}` : '';
}
const birthDaySelect = initCustomSelect('[data-select-root="birth-day"]', {
  options: BIRTH_DAY_OPTIONS, placeholder: 'Day', onChange: updateBirthDateHidden, menuMinWidth: 110,
});
const birthMonthSelect = initCustomSelect('[data-select-root="birth-month"]', {
  options: BIRTH_MONTH_OPTIONS, placeholder: 'Month', onChange: updateBirthDateHidden, menuMinWidth: 160,
});
const birthYearSelect = initCustomSelect('[data-select-root="birth-year"]', {
  options: BIRTH_YEAR_OPTIONS, placeholder: 'Year', onChange: updateBirthDateHidden, menuMinWidth: 110,
});

function openEditProfile(user) {
  editAvatarUrl = user.avatar_url || null;
  paintAvatar($('#edit-avatar-preview'), user);
  $('#edit-display-name').value = user.display_name;
  $('#edit-bio').value = user.bio || '';
  genderSelect.setValue(user.gender || '');
  const parts = user.birth_date && /^\d{4}-\d{2}-\d{2}$/.test(user.birth_date) ? user.birth_date.split('-') : null;
  birthYearSelect.setValue(parts ? parts[0] : '');
  birthMonthSelect.setValue(parts ? parts[1] : '');
  birthDaySelect.setValue(parts ? parts[2] : '');
  updateBirthDateHidden();
  $('#edit-profile-modal').classList.remove('hidden');
}

$('#edit-cancel-btn').addEventListener('click', () => $('#edit-profile-modal').classList.add('hidden'));
$('#edit-close-x').addEventListener('click', () => $('#edit-profile-modal').classList.add('hidden'));

$('#edit-avatar-input').addEventListener('change', async (e) => {
  let file = e.target.files[0];
  if (!file) return;
  try {
    file = await openCropModal(file);
    editAvatarUrl = await uploadFile(file);
    $('#edit-avatar-preview').style.backgroundImage = `url(${editAvatarUrl})`;
    $('#edit-avatar-preview').textContent = '';
  } catch (err) {
    showToast(err.message);
  } finally {
    e.target.value = '';
  }
});

$('#edit-save-btn').addEventListener('click', async () => {
  try {
    const updated = await api('/users/me', {
      method: 'PATCH',
      body: JSON.stringify({
        display_name: $('#edit-display-name').value.trim(),
        bio: $('#edit-bio').value.trim(),
        avatar_url: editAvatarUrl,
        gender: $('#edit-gender').value,
        birth_date: $('#edit-birth-date').value,
      }),
    });
    state.me = { ...state.me, ...updated };
    paintAvatar($('#me-avatar'), state.me);
    paintAvatar($('#composer-avatar'), state.me);
    $('#me-name').textContent = state.me.display_name;
    $('#edit-profile-modal').classList.add('hidden');
    loadProfile(updated.username);
  } catch (err) {
    showToast(err.message);
  }
});

// ---- Followers / following modal ----
async function openPeopleModal(username, kind) {
  $('#people-modal-title').textContent = kind === 'followers' ? 'Followers' : 'Following';
  const listEl = $('#people-modal-list');
  listEl.innerHTML = '<div class="empty-state">Loading…</div>';
  $('#people-modal').classList.remove('hidden');
  try {
    const data = await api(`/users/${username}/${kind}`);
    if (data.private) {
      listEl.innerHTML = emptyState('i-lock', `This account is private. Follow to see who ${kind === 'followers' ? 'follows them' : 'they follow'}.`);
      return;
    }
    renderPeopleList(listEl, data.items);
  } catch (err) {
    listEl.innerHTML = emptyState('i-close', err.message);
  }
}

$('#people-modal-close-x').addEventListener('click', () => $('#people-modal').classList.add('hidden'));
$('#people-modal').addEventListener('click', (e) => { if (e.target.id === 'people-modal') $('#people-modal').classList.add('hidden'); });

function renderPeopleList(container, people) {
  container.innerHTML = '';
  if (people.length === 0) {
    container.innerHTML = emptyState('i-planet', 'No one in this orbit yet.');
    return;
  }
  people.forEach((p) => container.appendChild(renderPersonRow(p)));
}

function renderPersonRow(person) {
  const tpl = $('#person-row-template').content.cloneNode(true);
  const link = tpl.querySelector('.person-link');
  link.href = `#/u/${person.username}`;
  link.addEventListener('click', () => {
    $('#people-modal').classList.add('hidden');
    closeOverlays();
  });
  paintAvatar(tpl.querySelector('.person-avatar'), person);
  tpl.querySelector('.person-display-name').textContent = person.display_name;
  tpl.querySelector('.person-username').textContent = `@${person.username}`;

  const followBtn = tpl.querySelector('.follow-btn');
  if (person.username === state.me.username) {
    followBtn.classList.add('hidden');
  } else {
    applyFollowState(followBtn, person.followed_by_viewer, person.request_pending);
    followBtn.addEventListener('click', async () => {
      const data = await api(`/users/${person.username}/follow`, { method: 'POST' });
      applyFollowState(followBtn, data.following, data.requested);
      loadSuggestedPeople();
    });
  }
  return tpl.querySelector('.person-row');
}

// ---- Suggested people (right rail) ----
async function loadSuggestedPeople() {
  const el = $('#suggested-list');
  try {
    const data = await api('/users/suggested/for-me');
    el.innerHTML = '';
    if (data.items.length === 0) {
      el.innerHTML = '<div class="empty-state" style="padding:16px 4px;">You\'re following everyone here.</div>';
      return;
    }
    data.items.forEach((p) => el.appendChild(renderPersonRow(p)));
  } catch (err) {
    el.innerHTML = '';
  }
}

// ---- Search overlay ----
// Recent searches (Instagram/Facebook-style): shown when the search box is
// empty, each removable on its own, plus a Clear all — kept client-side
// (per account) since it's purely a personal convenience, not something
// that needs to sync across devices.
function recentSearchesKey() { return `pulse_recent_searches_${state.me ? state.me.id : 'anon'}`; }
function getRecentSearches() {
  try { return JSON.parse(localStorage.getItem(recentSearchesKey()) || '[]'); } catch (e) { return []; }
}
function saveRecentSearches(list) {
  try { localStorage.setItem(recentSearchesKey(), JSON.stringify(list.slice(0, 15))); } catch (e) { /* ignore */ }
}
function addRecentSearch(person) {
  const list = getRecentSearches().filter((p) => p.username !== person.username);
  list.unshift({ username: person.username, display_name: person.display_name, avatar_url: person.avatar_url || null });
  saveRecentSearches(list);
}
function removeRecentSearch(username) {
  saveRecentSearches(getRecentSearches().filter((p) => p.username !== username));
}
function renderRecentSearches() {
  const panel = $('#search-results');
  const recents = getRecentSearches();
  panel.innerHTML = '';
  if (recents.length === 0) {
    panel.innerHTML = emptyState('i-telescope', 'Search for people to see them here.');
    return;
  }
  const header = document.createElement('div');
  header.className = 'recent-search-header';
  header.innerHTML = '<span>Recent</span><button type="button" class="recent-search-clear-all">Clear all</button>';
  header.querySelector('.recent-search-clear-all').addEventListener('click', () => {
    saveRecentSearches([]);
    renderRecentSearches();
  });
  panel.appendChild(header);
  recents.forEach((p) => {
    const row = renderPersonRow(p);
    row.classList.add('recent-search-row');
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'recent-search-remove-btn';
    removeBtn.title = 'Remove from recent searches';
    removeBtn.innerHTML = '<svg class="icon icon-xs"><use href="#i-close"/></svg>';
    removeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeRecentSearch(p.username);
      renderRecentSearches();
    });
    row.appendChild(removeBtn);
    row.querySelector('.person-link').addEventListener('click', () => addRecentSearch(p));
    panel.appendChild(row);
  });
}

$('#rail-search-btn').addEventListener('click', () => {
  $('#notif-overlay').classList.add('hidden');
  $('#search-overlay').classList.remove('hidden');
  $('#search-input').value = '';
  renderRecentSearches();
  setTimeout(() => $('#search-input').focus(), 50);
});
$('#search-close-btn').addEventListener('click', () => $('#search-overlay').classList.add('hidden'));
$('#search-overlay').addEventListener('click', (e) => { if (e.target.id === 'search-overlay') $('#search-overlay').classList.add('hidden'); });

let searchDebounce = null;
$('#search-input').addEventListener('input', (e) => {
  const q = e.target.value.trim();
  clearTimeout(searchDebounce);
  const panel = $('#search-results');
  if (!q) {
    renderRecentSearches();
    return;
  }
  searchDebounce = setTimeout(async () => {
    try {
      const data = await api(`/users/search?q=${encodeURIComponent(q)}`);
      panel.innerHTML = '';
      if (data.items.length === 0) {
        panel.innerHTML = emptyState('i-telescope', 'No one found out there.');
      } else {
        data.items.forEach((p) => {
          const row = renderPersonRow(p);
          row.querySelector('.person-link').addEventListener('click', () => addRecentSearch(p));
          panel.appendChild(row);
        });
      }
    } catch (err) {
      // silent
    }
  }, 250);
});

// ---- New message (search someone and jump straight into a DM with them,
// instead of having to open their profile and hit "Message" first) ----
$('#new-message-btn').addEventListener('click', () => {
  $('#new-message-modal').classList.remove('hidden');
  $('#new-message-search-input').value = '';
  $('#new-message-results').innerHTML = '';
  setTimeout(() => $('#new-message-search-input').focus(), 50);
});
$('#new-message-close-x').addEventListener('click', () => $('#new-message-modal').classList.add('hidden'));
$('#new-message-modal').addEventListener('click', (e) => { if (e.target.id === 'new-message-modal') $('#new-message-modal').classList.add('hidden'); });

function renderMessageSearchRow(person) {
  const row = renderPersonRow(person);
  const followBtn = row.querySelector('.follow-btn');
  if (followBtn) followBtn.classList.add('hidden');
  const link = row.querySelector('.person-link');
  link.addEventListener('click', (e) => {
    e.preventDefault();
    $('#new-message-modal').classList.add('hidden');
    location.hash = `#/messages/${person.username}`;
  });
  return row;
}

let newMessageSearchDebounce = null;
$('#new-message-search-input').addEventListener('input', (e) => {
  const q = e.target.value.trim();
  clearTimeout(newMessageSearchDebounce);
  const panel = $('#new-message-results');
  if (!q) {
    panel.innerHTML = '';
    return;
  }
  newMessageSearchDebounce = setTimeout(async () => {
    try {
      const data = await api(`/users/search?q=${encodeURIComponent(q)}`);
      panel.innerHTML = '';
      const others = data.items.filter((p) => p.username !== state.me.username);
      if (others.length === 0) {
        panel.innerHTML = emptyState('i-telescope', 'No one found out there.');
      } else {
        others.forEach((p) => panel.appendChild(renderMessageSearchRow(p)));
      }
    } catch (err) {
      // silent
    }
  }, 250);
});

// ---- Notifications ----
const NOTIF_ICON = { like: 'i-star', comment: 'i-comment', follow: 'i-planet', follow_request: 'i-planet', mention: 'i-at' };

function notifText(n) {
  const name = `<b>${escapeHtml(n.actor.display_name)}</b>`;
  if (n.type === 'like') return `${name} liked your post${n.post_preview ? ` "${escapeHtml(n.post_preview)}"` : ''}`;
  if (n.type === 'comment_like') return `${name} liked your comment`;
  if (n.type === 'comment') return `${name} commented on your post`;
  if (n.type === 'follow') return `${name} started following you`;
  if (n.type === 'follow_request') return `${name} requested to follow you`;
  if (n.type === 'mention') return `${name} mentioned you`;
  return `${name} did something`;
}

// Likes/comments/mentions jump straight to the post the event happened
// on; a follow has no post to jump to, so it still goes to the
// follower's profile — that's the one case a profile link is actually
// the right destination.
function notifTargetHash(n) {
  if ((n.type === 'like' || n.type === 'comment_like' || n.type === 'comment' || n.type === 'mention') && n.post_id) {
    return `#/post/${n.post_id}${n.type === 'comment' ? '/comments' : ''}`;
  }
  return `#/u/${n.actor.username}`;
}

// The Signals modal has a 20s background poll (see setInterval below) on
// top of explicit reloads right after Accept/Decline. Without this guard,
// a poll that started BEFORE an accept/decline but resolves AFTER it can
// overwrite the freshly-reconciled list with the stale pre-action data --
// the accepted/declined request reappearing until an actual page refresh.
// Only the most-recently-STARTED call is allowed to paint the list.
let notifLoadSeq = 0;
async function loadNotifications() {
  const seq = ++notifLoadSeq;
  try {
    const data = await api('/notifications');
    if (seq !== notifLoadSeq) return;
    const badge = $('#notif-badge');
    if (data.unread_count > 0) {
      badge.textContent = data.unread_count > 9 ? '9+' : data.unread_count;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
    const listEl = $('#notif-list');
    listEl.innerHTML = '';
    if (data.items.length === 0) {
      listEl.innerHTML = emptyState('i-bell', 'All quiet — no signals yet.');
      return;
    }
    data.items.forEach((n) => {
      const row = document.createElement('div');
      row.className = `notif-item${n.read ? '' : ' unread'}`;
      const isRequest = n.type === 'follow_request';
      row.innerHTML = `
        <span class="notif-icon-wrap">
          <span class="avatar avatar-sm"></span>
          <span class="notif-type-icon ${n.type}"><svg class="icon"><use href="#${NOTIF_ICON[n.type] || 'i-bell'}"/></svg></span>
        </span>
        <div class="notif-body">
          <div class="notif-text">${notifText(n)}</div>
          <div class="notif-time">${timeAgo(n.created_at)} ago</div>
          ${isRequest ? `
            <div class="notif-request-actions">
              <button type="button" class="primary-btn notif-accept-btn">Accept</button>
              <button type="button" class="secondary-btn notif-decline-btn">Decline</button>
            </div>` : ''}
        </div>`;
      paintAvatar(row.querySelector('.avatar'), n.actor);
      if (isRequest) {
        // A pending follow request is acted on right here, not navigated
        // away from — clicking elsewhere on the row still jumps to the
        // requester's profile, same as a plain follow notification.
        row.querySelector('.notif-accept-btn').addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await api(`/users/follow-requests/${n.request_id}/accept`, { method: 'POST' });
            showToast(`You accepted @${n.actor.username}'s follow request.`, 'success');
            row.remove();
            if ($('#notif-list').children.length === 0) $('#notif-list').innerHTML = emptyState('i-bell', 'All quiet — no signals yet.');
            // Reconcile with the server instead of trusting the optimistic
            // row.remove() alone -- also guards against a slightly-older
            // in-flight poll (see notifLoadSeq) painting this request back
            // in as if it were still pending.
            loadNotifications();
          } catch (err) { showToast(err.message); }
        });
        row.querySelector('.notif-decline-btn').addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await api(`/users/follow-requests/${n.request_id}/decline`, { method: 'POST' });
            row.remove();
            if ($('#notif-list').children.length === 0) $('#notif-list').innerHTML = emptyState('i-bell', 'All quiet — no signals yet.');
            loadNotifications();
          } catch (err) { showToast(err.message); }
        });
      }
      row.style.cursor = 'pointer';
      row.addEventListener('click', () => { location.hash = notifTargetHash(n); });
      listEl.appendChild(row);
    });
  } catch (err) {
    // notifications are non-critical
  }
}

$('#rail-notif-btn').addEventListener('click', async () => {
  $('#search-overlay').classList.add('hidden');
  $('#notif-overlay').classList.remove('hidden');
  await loadNotifications();
  await api('/notifications/read-all', { method: 'POST' });
  $('#notif-badge').classList.add('hidden');
});
$('#notif-close-btn').addEventListener('click', () => $('#notif-overlay').classList.add('hidden'));
$('#notif-overlay').addEventListener('click', (e) => { if (e.target.id === 'notif-overlay') $('#notif-overlay').classList.add('hidden'); });

// This stays on as a resiliency net (see connectSocket() below for the
// live path) -- 20s is fine for a fallback that should rarely matter.
setInterval(() => {
  if (state.me) {
    loadNotifications();
    loadCommsUnreadCount();
  }
}, 20000);

// ---- Real-time (Socket.IO) ----
// One shared connection per session, authenticated the same way every
// REST call already is (the JWT from localStorage), just handed over
// once at connect time instead of per-request. Everything downstream --
// messages, typing, notifications, comment/like counts -- pushes through
// this instead of a poll finding out up to several seconds later.
let socket = null;

function connectSocket() {
  if (socket) return;
  if (typeof io !== 'function' || !state.token) return;
  socket = io({ auth: { token: state.token } });

  socket.on('message:new', (msg) => {
    const otherId = msg.sender_id === state.me.id ? msg.recipient_id : msg.sender_id;
    if (activeThreadUsername && threadOther && threadOther.id === otherId) {
      fetchThread(activeThreadUsername, false);
    }
    loadConversations();
    loadCommsUnreadCount();
  });

  socket.on('message:read', ({ by }) => {
    if (activeThreadUsername && threadOther && threadOther.id === by) {
      fetchThread(activeThreadUsername, false);
    }
  });

  socket.on('typing', ({ fromUserId }) => {
    if (activeThreadUsername && threadOther && threadOther.id === fromUserId) {
      noteTypingPing();
    }
  });

  socket.on('notification:new', ({ unread_count }) => {
    const badge = $('#notif-badge');
    if (unread_count > 0) {
      badge.textContent = unread_count > 9 ? '9+' : unread_count;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
    if (!$('#notif-overlay').classList.contains('hidden')) loadNotifications();
  });

  socket.on('post:like', ({ postId, like_count }) => {
    document.querySelectorAll(`.post[data-post-id="${postId}"] .like-count`).forEach((el) => {
      el.textContent = like_count;
    });
  });

  socket.on('post:comment', (payload) => {
    document.querySelectorAll(`.post[data-post-id="${payload.post_id}"]`).forEach((article) => {
      if (payload.comment_count != null) {
        const countEl = article.querySelector('.comment-count');
        if (countEl) countEl.textContent = payload.comment_count;
      }
      if (article._appendLiveComment) article._appendLiveComment(payload);
    });
  });
}

function disconnectSocket() {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}

// ---- Messaging ----
const QUICK_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '😡'];
const STICKERS = [
  '🚀', '🛸', '🪐', '⭐', '☄️', '👽', '🌌', '🌠', '🌍', '🔭',
  '😂', '🤣', '😍', '🥰', '😘', '😎', '🥳', '😭', '😡', '🤯',
  '🤔', '😴', '🤗', '😏', '🙄', '😱', '🤩', '🥺', '😬', '🫠',
  '👍', '👎', '👏', '🙌', '🙏', '💪', '✌️', '🤝', '👋', '🫡',
  '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💔', '💯',
  '🔥', '✨', '💫', '💥', '💢', '💦', '🎉', '🎊', '🎁', '🎈',
  '🐶', '🐱', '🦊', '🐼', '🐨', '🦁', '🐸', '🐵', '🦄', '🐙',
  '🍕', '🍔', '🍟', '🍩', '🍰', '🍫', '☕', '🍺', '🍎', '🍉',
  '⚽', '🏀', '🎮', '🎧', '🎸', '🎨', '📸', '🎬', '🏆', '🎯',
  '💀', '👻', '🤡', '👑', '💎', '💰', '🔔', '💡', '⏰', '🔑',
  // Extra cute set — original, plain Unicode characters in that same
  // playful sticker-pack spirit (not any app's branded character art).
  '🐻‍❄️', '🐥', '🐣', '🦆', '🦇', '🐺', '🐗', '🦓', '🦏', '🦛',
  '🐪', '🐫', '🦙', '🦘', '🐎', '🐕', '🐩', '🐈', '🐈‍⬛', '🦃',
  '🦚', '🦜', '🦢', '🦩', '🐇', '🐁', '🐀', '🐿️', '🦔', '🐾',
  '🐛', '🐌', '🐞', '🐜', '🦗', '🕷️', '🦂', '🦎', '🦕', '🦑',
  '🦐', '🦀', '🐡', '🐠', '🐟', '🐋', '🐊', '🦭', '🐅', '🐆',
  '🦌', '🐐', '🐖', '🐂', '🐃', '🥐', '🍞', '🧀', '🥞', '🧇',
  '🍗', '🍖', '🥓', '🍤', '🍱', '🍲', '🍛', '🍚', '🍙', '🍘',
  '🥟', '🍢', '🍡', '🍧', '🍨', '🍦', '🥧', '🍮', '🍿', '🧁',
  '🍯', '🌧️', '⛈️', '🌩️', '🌨️', '🌞', '🍃', '🪷', '🎋', '🎍',
  '🥹', '🥲', '😻', '💌', '🫰', '🙆', '🙅', '💃', '🕺', '🧸',
  '🎠', '🧿', '🪄', '🔮', '🎐', '🪅', '🪆', '🧵', '🪡', '🧶',

  // Extra batch added on request
  '✅', '❌', '⚠️', '🚫', '🆗', '🆕', '🎩', '💍', '🕶️', '🃏',
  '🎴', '🥁', '🎷', '🎺', '🎀', '🍭', '🌈', '☀️', '⛄', '🌊',
  '🍀', '🌻', '🌹', '🦋', '🐢', '🦖', '🐬', '🐳', '🐯', '🐰',
];
const CHAT_THEMES = [
  { id: 'supernova', label: 'Supernova', swatch: 'linear-gradient(135deg, #b45309, #f59e0b)' },
  { id: 'blackhole', label: 'Blackhole', swatch: 'linear-gradient(135deg, #14101f, #4c1d95)' },
  { id: 'aurora', label: 'Aurora', swatch: 'linear-gradient(135deg, #059669, #22d3c5)' },
  { id: 'solarflare', label: 'Solar Flare', swatch: 'linear-gradient(135deg, #b91c1c, #f97316)' },
  { id: 'deepspace', label: 'Deep Space', swatch: 'linear-gradient(135deg, #1e3a8a, #4338ca)' },
  { id: 'martian', label: 'Martian Dust', swatch: 'linear-gradient(135deg, #9a3412, #c2410c)' },
  { id: 'lunar', label: 'Lunar Silver', swatch: 'linear-gradient(135deg, #94a3b8, #e2e8f0)' },
  { id: 'galaxyswirl', label: 'Galaxy Swirl', swatch: 'linear-gradient(135deg, #7c3aed, #ec4899 55%, #3b82f6)' },
  { id: 'ionstorm', label: 'Ion Storm', swatch: 'linear-gradient(135deg, #0ea5e9, #22d3ee)' },
  { id: 'cosmicdust', label: 'Cosmic Dust', swatch: 'linear-gradient(135deg, #be185d, #f0abfc)' },
  { id: 'voidmono', label: 'Void Mono', swatch: 'linear-gradient(135deg, #27272a, #52525b)' },
];
// A broad, standard Unicode emoji set (not any app's proprietary art —
// just the characters themselves) so the picker isn't limited to a
// couple dozen options.
const EMOJI_LIST = [
  // Smileys & emotion
  '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃', '😉', '😊', '😇', '🥰', '😍', '🤩',
  '😘', '😗', '😚', '😙', '😋', '😛', '😜', '🤪', '😝', '🤑', '🤗', '🤭', '🤫', '🤔', '🤐', '🤨',
  '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '🤥', '😌', '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕',
  '🤢', '🤮', '🤧', '🥵', '🥶', '🥴', '😵', '🤯', '🤠', '🥳', '🥸', '😎', '🤓', '🧐', '😕', '😟',
  '🙁', '😮', '😯', '😲', '😳', '🥺', '😦', '😧', '😨', '😰', '😥', '😢', '😭', '😱', '😖', '😣',
  '😞', '😓', '😩', '😫', '🥱', '😤', '😡', '😠', '🤬', '😈', '👿', '💀', '☠️', '💩', '🤡', '👹',
  // Gestures & people
  '👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆',
  '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '👐', '🤲', '🙏', '💪', '🦵', '🦶',
  '👀', '👁️', '👅', '👄', '💋', '🫶', '🤝', '💅', '🧠',
  // Hearts & symbols
  '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖',
  '💘', '💝', '💟', '☮️', '✝️', '☪️', '🕉️', '☸️', '✡️', '🔯', '♻️', '⚜️', '🔱', '📛', '🈳', '🈶',
  '💯', '💢', '💥', '💫', '💦', '💨', '🕳️', '💣', '💬', '👁️‍🗨️', '🗨️', '🗯️', '💭', '💤',
  // Space & sky (matches the app's theme)
  '⭐', '🌟', '✨', '☄️', '🚀', '🛸', '🪐', '🌌', '🌍', '🌎', '🌏', '🌙', '🌛', '🌜', '🌚', '🌝',
  '🌕', '🌖', '🌗', '🌘', '🌑', '🌒', '🌓', '🌔', '☀️', '🌤️', '⛅', '🌦️', '🌈', '☁️', '⚡', '🔥',
  '❄️', '☃️', '⛄', '🌊', '💧', '🌪️', '🌫️', '👽', '🤖',
  // Animals & nature
  '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🙈',
  '🙉', '🙊', '🐔', '🐧', '🐦', '🐤', '🦄', '🐴', '🐝', '🦋', '🐢', '🐍', '🦖', '🐙', '🦈', '🐬',
  '🐳', '🐘', '🦒', '🐄', '🐑', '🐓', '🦉', '🌵', '🌲', '🌳', '🌴', '🌱', '🌿', '☘️', '🍀', '🌷',
  '🌹', '🌺', '🌸', '🌼', '🌻',
  // Food & drink
  '🍏', '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍈', '🍒', '🍑', '🥭', '🍍', '🥥',
  '🥝', '🍅', '🍆', '🥑', '🥦', '🥕', '🌽', '🌶️', '🍕', '🍔', '🍟', '🌭', '🥪', '🌮', '🌯', '🍜',
  '🍣', '🍰', '🎂', '🍩', '🍪', '🍫', '🍬', '🍭', '☕', '🍵', '🧋', '🍺', '🍻', '🥂', '🍷', '🍹',
  // Activities & travel
  '⚽', '🏀', '🏈', '⚾', '🎾', '🏐', '🏉', '🎱', '🏓', '🏸', '🥊', '🎮', '🎧', '🎸', '🎹', '🎨',
  '🎬', '📸', '🎤', '🎯', '🎲', '🧩', '🚗', '🚕', '🚌', '✈️', '🚁', '⛵', '🚲', '🏍️', '🚂', '🗺️',
  '🏔️', '🏖️', '🏝️', '🎡', '🎢', '🎪',
  // Objects & misc
  '💎', '🔔', '🎵', '🎶', '💡', '🔦', '🏆', '🏅', '🎖️', '🎗️', '🎀', '🎁', '🎈', '🎉', '🎊', '🪩',
  '📱', '💻', '⌚', '📷', '🔑', '💰', '💸', '📝', '✏️', '📌', '📎', '🔒', '🔓', '⏰', '⌛', '🧭',
  // More vehicles & places
  '🚙', '🚎', '🏎️', '🚓', '🚑', '🚒', '🚐', '🛻', '🚚', '🚛',
  '🚜', '🛵', '🛺', '🛴', '🚨', '🚔', '🚍', '🚘', '🚖', '🛫',
  '🛬', '🛩️', '🚆', '🚇', '🚈', '🚉', '🚊', '🚝', '🚞', '🚋',
  '🚃', '🚄', '🚅', '⛴️', '🛳️', '🚤', '🛶', '⚓', '⛽', '🚧',
  '🚦', '🚥', '🗽', '🗼', '🏰', '🏯', '🏟️', '⛲', '⛱️', '🏜️',
  '🌋', '🗻', '⛰️', '🏕️', '⛺', '🏠', '🏡', '🏘️', '🏚️', '🏗️',
  '🏭', '🏢', '🏬', '🏣', '🏤', '🏥', '🏦', '🏨', '🏪', '🏫',
  '🏩', '💒', '🏛️', '⛪', '🕌', '🕍', '🛕', '🕋', '⛩️', '🥎',
  // More sports & activities
  '🥏', '🪀', '🏒', '🏑', '🥍', '🏏', '🥅', '⛳', '🪁', '🏹',
  '🎣', '🤿', '🥋', '🎽', '🛹', '🛼', '🛷', '⛸️', '🥌', '🎿',
  '⛷️', '🏂', '🪂', '🏋️', '🤸', '⛹️', '🤺', '🤾', '🏌️', '🏇',
  '🧘', '🏄', '🏊', '🤽', '🚣', '🧗', '🚵', '🚴', '🥇', '🥈',
  // More tech & office
  '🥉', '🖥️', '🖨️', '⌨️', '🖱️', '💽', '💾', '💿', '📀', '📲',
  '☎️', '📞', '📟', '📠', '📺', '📻', '🎙️', '🎚️', '🎛️', '⏱️',
  '⏲️', '🕰️', '⏳', '📡', '🔋', '🔌', '🕯️', '🧯', '🛢️', '💵',
  // More faces, hands, people, mythical beings, animals, plants & food
  // (200 fresh entries, none repeating anything above — searchable below
  // via EMOJI_KEYWORDS, keyword data adapted from the MIT-licensed
  // emojilib project)
  '☺️', '☹️', '👺', '👻', '👾', '😺', '😸', '😹', '😻', '😼',
  '😽', '🙀', '😿', '😾', '💌', '🖕', '✍️', '🤳', '🦾', '🦿',
  '👂', '🦻', '👃', '🦷', '🦴', '👶', '🧒', '👦', '👧', '🧑',
  '👱', '👨', '🧔', '👩', '🧓', '👴', '👵', '🙍', '🙎', '🙅',
  '🙆', '💁', '🙋', '🧏', '🙇', '🤦', '🤷', '👮', '🕵️', '💂',
  '👷', '🤴', '👸', '👳', '👲', '🧕', '🤵', '👰', '🤰', '🤱',
  '👼', '🎅', '🤶', '🦸', '🦹', '🧙', '🧚', '🧛', '🧜', '🧝',
  '🧞', '🧟', '💆', '💇', '🚶', '🧍', '🧎', '🏃', '💃', '🕺',
  '🕴️', '👯', '🧖', '🤼', '🤹', '🛀', '🛌', '👭', '👫', '👬',
  '💏', '💑', '👪', '🗣️', '👤', '👥', '👣', '🐒', '🦍', '🦧',
  '🐕', '🦮', '🐩', '🐺', '🦝', '🐈', '🐅', '🐆', '🐎', '🦓',
  '🦌', '🐂', '🐃', '🐖', '🐗', '🐽', '🐏', '🐐', '🐪', '🐫',
  '🦙', '🦏', '🦛', '🐁', '🐀', '🐇', '🐿️', '🦔', '🦇', '🦥',
  '🦦', '🦨', '🦘', '🦡', '🐾', '🦃', '🐣', '🐥', '🕊️', '🦅',
  '🦆', '🦢', '🦩', '🦚', '🦜', '🐊', '🦎', '🐲', '🐉', '🦕',
  '🐋', '🐟', '🐠', '🐡', '🐚', '🐌', '🐛', '🐜', '🐞', '🦗',
  '🕷️', '🕸️', '🦂', '🦟', '🦠', '💐', '💮', '🏵️', '🥀', '🌾',
  '🍁', '🍂', '🍃', '🥔', '🥒', '🥬', '🧄', '🧅', '🍄', '🥜',
  '🌰', '🍞', '🥐', '🥖', '🥨', '🥯', '🥞', '🧇', '🧀', '🍖',
  '🍗', '🥩', '🥓', '🥙', '🧆', '🥚', '🍳', '🥘', '🍲', '🥣',

  // ---- Additional set added on request (more categories: clothing,
  // tools, music/games, status & arrow symbols, zodiac, a curated flag
  // set) ----
  // Clothing & accessories
  '👓', '🕶️', '🥽', '🥼', '🦺', '👔', '👕', '👖',
  '🧣', '🧤', '🧥', '🧦', '👗', '👘', '🥻', '👙',
  '👚', '👛', '👜', '💼', '🛍️', '🎓', '🎩', '🧢',
  '⛑️', '💄', '👞', '👟', '🥾', '👠', '👡', '👢',
  '🩰',
  // Home & tools
  '🔨', '🪓', '⛏️', '🪚', '🔧', '🔩', '⚙️', '🪤',
  '🧲', '🪒', '🧽', '🧴', '🪥', '🧷', '🧹', '🪣',
  '🧺', '🧻', '🪞', '🛁', '🚿', '🚽', '🪑', '🛋️',
  '🛏️', '🚪', '🪟', '🧳', '🎒',
  // Music & games
  '🎼', '🎻', '🎺', '🎷', '🪕', '🥁', '♠️', '♥️',
  '♦️', '♣️', '🃏', '🀄', '🎴', '🧮',
  // Status, arrows & symbols
  '✅', '❌', '⚠️', '🚫', '🛑', '🔞', '➡️', '⬅️',
  '⬆️', '⬇️', '↗️', '↘️', '↙️', '↖️', '↩️', '↪️',
  '🔄', '🔀', '🔁', '🔂', '▶️', '⏸️', '⏭️', '⏮️',
  '🔴', '🟠', '🟡', '🟢', '🔵', '🟣', '⚫', '⚪',
  '🟥', '🟧', '🟨', '🟩', '🟦', '🟪', '⬛', '⬜',
  '🆗', '🆕', '🆓', '🆒', '🆙', '🔟', '⚖️',
  // Zodiac
  '♈', '♉', '♊', '♋', '♌', '♍', '♎', '♏',
  '♐', '♑', '♒', '♓',
  // Flags (a curated set, not the full ~260)
  '🇺🇳', '🏳️', '🏴', '🏁', '🚩', '🏳️‍🌈', '🇮🇳', '🇺🇸',
  '🇬🇧', '🇨🇦', '🇦🇺', '🇯🇵', '🇰🇷', '🇨🇳', '🇩🇪', '🇫🇷',
  '🇮🇹', '🇪🇸', '🇧🇷', '🇷🇺', '🇲🇽', '🇿🇦', '🇦🇪', '🇸🇬',
];
// Search index for the emoji pickers: emoji -> space-joined lowercase
// keywords (name + synonyms), adapted from the MIT-licensed emojilib
// project. Search is a simple substring match against these strings.
const EMOJI_KEYWORDS = {
  "😀": "grinning_face face smile happy joy :d grin smiley",
  "😃": "grinning_face_with_big_eyes face happy joy haha :d :) smile funny mouth open smiley smiling",
  "😄": "grinning_face_with_smiling_eyes face happy joy funny haha laugh like :d :) smile eye grin mouth open pleased smiley",
  "😁": "beaming_face_with_smiling_eyes face happy smile joy kawaii eye grin grinning",
  "😆": "grinning_squinting_face happy joy lol satisfied haha face glad xd laugh big closed eyes grin laughing mouth open smile smiling tightly",
  "😅": "grinning_face_with_sweat face hot happy laugh sweat smile relief cold exercise mouth open smiling",
  "🤣": "rolling_on_the_floor_laughing face rolling floor laughing lol haha rofl laugh rotfl",
  "😂": "face_with_tears_of_joy face cry tears weep happy happytears haha crying laugh laughing lol tear",
  "🙂": "slightly_smiling_face face smile fine happy this",
  "🙃": "upside_down_face face flipped silly smile sarcasm",
  "😉": "winking_face face happy mischievous secret ;) smile eye flirt wink winky",
  "😊": "smiling_face_with_smiling_eyes face smile happy flushed crush embarrassed shy joy ^^ blush eye proud smiley",
  "😇": "smiling_face_with_halo face angel heaven halo innocent fairy fantasy smile tale",
  "🥰": "smiling_face_with_hearts face love like affection valentines infatuation crush hearts adore eyes three",
  "😍": "smiling_face_with_heart_eyes face love like affection valentines infatuation crush heart eye shaped smile",
  "🤩": "star_struck face smile starry eyes grinning excited eyed wow",
  "😘": "face_blowing_a_kiss face love like affection valentines infatuation kiss blow flirt heart kissing throwing",
  "😗": "kissing_face love like face 3 valentines infatuation kiss duck kissy whistling",
  "😚": "kissing_face_with_closed_eyes face love like affection valentines infatuation kiss eye kissy",
  "😙": "kissing_face_with_smiling_eyes face affection valentines infatuation kiss eye kissy smile whistle whistling",
  "😋": "face_savoring_food happy joy tongue smile face silly yummy nom delicious savouring goofy hungry lick licking lips smiling um yum",
  "😛": "face_with_tongue face prank childish playful mischievous smile tongue cheeky out stuck",
  "😜": "winking_face_with_tongue face prank childish playful mischievous smile wink tongue crazy eye joke out silly stuck",
  "🤪": "zany_face face goofy crazy excited eye eyes grinning large one small wacky wild",
  "😝": "squinting_face_with_tongue face prank playful mischievous smile tongue closed eye eyes horrible out stuck taste tightly",
  "🤑": "money_mouth_face face rich dollar money eyes sign",
  "🤗": "hugging_face face smile hug hands hugs open smiling",
  "🤭": "face_with_hand_over_mouth face whoops shock surprise blushing covering eyes quiet smiling",
  "🤫": "shushing_face face quiet shhh closed covering finger hush lips shh shush silence",
  "🤔": "thinking_face face hmmm think consider chin shade thinker throwing thumb",
  "🤐": "zipper_mouth_face face sealed zipper secret hush lips silence zip",
  "🤨": "face_with_raised_eyebrow face distrust scepticism disapproval disbelief surprise suspicious colbert mild one rock skeptic",
  "😐": "neutral_face indifference meh :| neutral deadpan faced mouth straight",
  "😑": "expressionless_face face indifferent -_- meh deadpan inexpressive mouth straight unexpressive",
  "😶": "face_without_mouth face blank mouthless mute no quiet silence silent",
  "😏": "smirking_face face smile mean prank smug sarcasm flirting sexual smirk suggestive",
  "😒": "unamused_face indifference bored straight face serious sarcasm unimpressed skeptical dubious ugh side_eye dissatisfied meh unhappy",
  "🙄": "face_with_rolling_eyes face eyeroll frustrated eye roll",
  "😬": "grimacing_face face grimace teeth awkward eek nervous",
  "🤥": "lying_face face lie pinocchio liar long nose",
  "😌": "relieved_face face relaxed phew massage happiness content pleased whew",
  "😔": "pensive_face face sad depressed upset dejected sadface sorrowful",
  "😪": "sleepy_face face tired rest nap bubble side sleep snot tear",
  "🤤": "drooling_face face drool",
  "😴": "sleeping_face face tired sleepy night zzz sleep snoring",
  "😷": "face_with_medical_mask face sick ill disease covid cold coronavirus doctor medicine surgical",
  "🤒": "face_with_thermometer sick temperature thermometer cold fever covid ill",
  "🤕": "face_with_head_bandage injured clumsy bandage hurt bandaged injury",
  "🤢": "nauseated_face face vomit gross green sick throw up ill barf disgust disgusted green face",
  "🤮": "face_vomiting face sick barf ill mouth open puke spew throwing up vomit",
  "🤧": "sneezing_face face gesundheit sneeze sick allergy achoo",
  "🥵": "hot_face face feverish heat red sweating overheated stroke",
  "🥶": "cold_face face blue freezing frozen frostbite icicles ice",
  "🥴": "woozy_face face dizzy intoxicated tipsy wavy drunk eyes groggy mouth uneven",
  "😵": "dizzy_face spent unconscious xox dizzy cross crossed dead eyes knocked out spiral eyes",
  "🤯": "exploding_head face shocked mind blown blowing explosion mad",
  "🤠": "cowboy_hat_face face cowgirl hat",
  "🥳": "partying_face face celebration woohoo birthday hat horn party",
  "🥸": "disguised face pretent brows glasses moustache disguise incognito nose",
  "😎": "smiling_face_with_sunglasses face cool smile summer beach sunglass best bright eye eyewear friends glasses mutual snapchat sun weather",
  "🤓": "nerd_face face nerdy geek dork glasses smiling",
  "🧐": "face_with_monocle face stuffy wealthy rich exploration inspection",
  "😕": "confused_face face indifference huh weird hmmm :/ meh nonplussed puzzled s",
  "😟": "worried_face face concern nervous :( sad sadface",
  "🙁": "slightly_frowning_face face frowning disappointed sad upset frown unhappy",
  "😮": "face_with_open_mouth face surprise impressed wow whoa :o surprised sympathy",
  "😯": "hushed_face face woo shh silence speechless stunned surprise surprised",
  "😲": "astonished_face face xox surprised poisoned amazed drunk face gasp gasping shocked totally",
  "😳": "flushed_face face blush shy flattered blushing dazed embarrassed eyes open shame wide",
  "🥺": "pleading_face face begging mercy cry tears sad grievance eyes glossy puppy simp",
  "😦": "frowning_face_with_open_mouth face aw what frown yawning",
  "😧": "anguished_face face stunned nervous pained",
  "😨": "fearful_face face scared terrified nervous fear oops shocked surprised",
  "😰": "anxious_face_with_sweat face nervous sweat blue cold concerned face mouth open rushed",
  "😥": "sad_but_relieved_face face phew sweat nervous disappointed eyebrow whew",
  "😢": "crying_face face tears sad depressed upset :'( cry tear",
  "😭": "loudly_crying_face sobbing face cry tears sad upset depressed bawling sob tear",
  "😱": "face_screaming_in_fear face munch scared omg alone fearful home horror scream shocked",
  "😖": "confounded_face face confused sick unwell oops :s mouth quivering scrunched",
  "😣": "persevering_face face sick no upset oops eyes helpless persevere scrunched struggling",
  "😞": "disappointed_face face sad upset depressed :( sadface",
  "😓": "downcast_face_with_sweat face hot sad tired exercise cold hard work",
  "😩": "weary_face face tired sleepy sad frustrated upset distraught wailing",
  "😫": "tired_face sick whine upset frustrated distraught exhausted fed up",
  "🥱": "yawning_face tired sleepy bored yawn",
  "😤": "face_with_steam_from_nose face gas phew proud pride triumph airing frustrated grievances look mad smug steaming won",
  "😡": "pouting_face angry mad hate despise enraged grumpy pout rage red",
  "😠": "angry_face mad face annoyed frustrated anger grumpy",
  "🤬": "face_with_symbols_on_mouth face swearing cursing cussing profanity expletive covering foul grawlix over serious",
  "😈": "smiling_face_with_horns devil horns evil fairy fantasy happy imp purple red devil smile tale",
  "👿": "angry_face_with_horns devil angry horns demon evil fairy fantasy goblin imp purple sad tale",
  "💀": "skull dead skeleton creepy death dead body danger face fairy grey halloween monster poison tale",
  "☠️": "skull_and_crossbones poison danger deadly scary death pirate evil body face halloween monster",
  "💩": "pile_of_poo hankey shitface fail turd shit comic crap dirt dog dung face monster poop smiling bad needs_improvement",
  "🤡": "clown_face face mock",
  "👹": "ogre monster red mask halloween scary creepy devil demon japanese_ogre creature face fairy fantasy oni tale shrek",
  "👋": "waving_hand wave hands gesture goodbye solong farewell hello hi palm body sign",
  "🤚": "raised_back_of_hand fingers raised backhand body",
  "🖐️": "hand_with_fingers_splayed hand fingers palm body finger five raised",
  "✋": "raised_hand fingers stop highfive palm ban body five high",
  "🖖": "vulcan_salute hand fingers spock star trek between body finger middle part prosper raised ring split",
  "👌": "ok_hand fingers limbs perfect ok okay body sign",
  "🤌": "pinched fingers size tiny small che finger gesture hand interrogation ma purse sarcastic vuoi",
  "🤏": "pinching_hand tiny small size amount body little",
  "✌️": "victory_hand fingers ohyeah hand peace victory two air body quotes sign v",
  "🤞": "crossed_fingers good lucky body cross finger hand hopeful index luck middle",
  "🤟": "love_you_gesture hand fingers gesture body i ily sign",
  "🤘": "sign_of_the_horns hand fingers evil_eye sign_of_horns rock_on body devil finger heavy metal",
  "🤙": "call_me_hand hands gesture shaka body phone sign",
  "👈": "backhand_index_pointing_left direction fingers hand left body finger point white",
  "👉": "backhand_index_pointing_right fingers hand direction right body finger point white",
  "👆": "backhand_index_pointing_up fingers hand direction up body finger middle point white",
  "👇": "backhand_index_pointing_down fingers hand direction down body finger point white",
  "☝️": "index_pointing_up hand fingers direction up body finger point secret white",
  "👍": "thumbs_up thumbsup yes awesome good agree accept cool hand like +1 approve body ok sign thumb",
  "👎": "thumbs_down thumbsdown no dislike hand -1 bad body bury disapprove sign thumb",
  "✊": "raised_fist fingers hand grasp body clenched power pump punch",
  "👊": "oncoming_fist angry violence fist hit attack hand body bro brofist bump clenched closed facepunch fisted punch sign",
  "🤛": "left_facing_fist hand fistbump body bump leftwards",
  "🤜": "right_facing_fist hand fistbump body bump rightwards right fist",
  "👏": "clapping_hands hands praise applause congrats yay body clap golf hand round sign",
  "🙌": "raising_hands gesture hooray yea celebration hands air arms banzai body both festivus hallelujah hand miracle person praise raised two",
  "👐": "open_hands fingers butterfly hands open body hand hug jazz sign",
  "🤲": "palms_up_together hands gesture cupped prayer body dua facing",
  "🙏": "folded_hands please hope wish namaste highfive pray thank you thanks appreciate ask body bow five gesture hand high person prayer pressed together",
  "💪": "flexed_biceps arm flex hand summer strong biceps bicep body comic feats flexing muscle muscles strength workout",
  "🦵": "leg kick limb body",
  "🦶": "foot kick stomp body",
  "👀": "eyes look watch stalk peek see body eye eyeballs face shifty wide",
  "👁️": "eye face look see watch stare body single",
  "👅": "tongue mouth playful body out taste",
  "👄": "mouth kiss body kissing lips",
  "💋": "kiss_mark face lips love like affection valentines heart kissing lipstick romance",
  "🫶": "heart hands love appreciation support",
  "🤝": "handshake agreement shake deal hand hands meeting shaking",
  "💅": "nail_polish nail_care beauty manicure finger fashion nail slay body cosmetics fingers nonchalant",
  "🧠": "brain smart intelligent body organ",
  "❤️": "red_heart love like valentines black heavy",
  "🧡": "orange_heart love like affection valentines",
  "💛": "yellow_heart love like affection valentines bf gold snapchat",
  "💚": "green_heart love like affection valentines nct",
  "💙": "blue_heart love like affection valentines brand neutral",
  "💜": "purple_heart love like affection valentines bts emoji",
  "🖤": "black_heart evil dark wicked",
  "🤍": "white_heart pure",
  "🤎": "brown_heart coffee",
  "💔": "broken_heart sad sorry break heart heartbreak breaking brokenhearted",
  "❣️": "heart_exclamation decoration love above an as dot heavy mark ornament punctuation red",
  "💕": "two_hearts love like affection valentines heart pink small",
  "💞": "revolving_hearts love like affection valentines heart two",
  "💓": "beating_heart love like affection valentines pink heart alarm heartbeat pulsating wifi",
  "💗": "growing_heart like love affection valentines pink excited heartpulse multiple nervous pulse triple",
  "💖": "sparkling_heart love like affection valentines excited sparkle sparkly stars heart",
  "💘": "heart_with_arrow love like heart affection valentines cupid lovestruck romance",
  "💝": "heart_with_ribbon love valentines box chocolate chocolates gift valentine",
  "💟": "heart_decoration purple-square love like",
  "☮️": "peace_symbol hippie sign",
  "✝️": "latin_cross christianity christian religion",
  "☪️": "star_and_crescent islam muslim religion",
  "🕉️": "om hinduism buddhism sikhism jainism aumkara hindu omkara pranava religion symbol",
  "☸️": "wheel_of_dharma hinduism buddhism sikhism jainism buddhist helm religion",
  "✡️": "star_of_david judaism jew jewish magen religion",
  "🔯": "dotted_six_pointed_star purple-square religion jewish hexagram dot fortune middle",
  "♻️": "recycling_symbol arrow environment garbage trash black green logo recycle universal reuse",
  "⚜️": "fleur_de_lis decorative scout new orleans saints scouts",
  "🔱": "trident_emblem weapon spear anchor pitchfork ship tool",
  "📛": "name_badge fire forbid tag tofu",
  "🈳": "japanese_vacancy_button kanji japanese chinese empty sky blue-square 7a7a available cjk ideograph meaning sign squared u7a7a unified “vacancy”",
  "🈶": "japanese_not_free_of_charge_button orange-square chinese have kanji charge” cjk exist ideograph meaning own sign squared u6709 unified “not",
  "💯": "hundred_points score perfect numbers century exam quiz test pass hundred 100 full keep symbol",
  "💢": "anger_symbol angry mad comic pop sign vein",
  "💥": "collision bomb explode explosion blown bang boom comic impact red spark symbol break",
  "💫": "dizzy star sparkle shoot magic circle comic symbol animations transitions",
  "💦": "sweat_droplets water drip oops comic drops plewds splashing symbol workout",
  "💨": "dashing_away wind air fast shoo fart smoke puff blow comic dash gust running steam symbol vaping",
  "🕳️": "hole embarrassing",
  "💣": "bomb boom explode explosion terrorism comic",
  "💬": "speech_balloon bubble words message talk chatting chat comic comment dialog text literals",
  "👁️‍🗨️": "eye_in_speech_bubble info am i witness",
  "🗨️": "left_speech_bubble words message talk chatting dialog",
  "🗯️": "right_anger_bubble caption speech thinking mad angry balloon zag zig",
  "💭": "thought_balloon bubble cloud speech thinking dream comic",
  "💤": "zzz sleepy tired dream bedtime boring comic sign sleep sleeping symbol",
  "⭐": "star night yellow gold medium white",
  "🌟": "glowing_star night sparkle awesome good magic glittery glow shining star2",
  "✨": "sparkles stars shine shiny cool awesome good magic entertainment glitter sparkle star",
  "☄️": "comet space",
  "🚀": "rocket launch ship staffmode nasa outer space outer_space fly shuttle vehicle deploy",
  "🛸": "flying_saucer transportation vehicle ufo alien extraterrestrial fantasy space",
  "🪐": "ringed_planet outerspace planets saturn saturnine space",
  "🌌": "milky_way photo space stars galaxy night sky universe weather",
  "🌍": "globe_showing_europe_africa globe world earth international planet",
  "🌎": "globe_showing_americas globe world usa earth international planet",
  "🌏": "globe_showing_asia_australia globe world east earth international planet",
  "🌙": "crescent_moon night sleep sky evening magic space weather",
  "🌛": "first_quarter_moon_face nature twilight planet space night evening sleep weather",
  "🌜": "last_quarter_moon_face nature twilight planet space night evening sleep weather",
  "🌚": "new_moon_face nature twilight planet space night evening sleep creepy dark molester weather",
  "🌝": "full_moon_face nature twilight planet space night evening sleep bright moonface smiley smiling weather",
  "🌕": "full_moon nature yellow twilight planet space night evening sleep symbol weather",
  "🌖": "waning_gibbous_moon nature twilight planet space night evening sleep waxing_gibbous_moon symbol weather",
  "🌗": "last_quarter_moon nature twilight planet space night evening sleep symbol weather",
  "🌘": "waning_crescent_moon nature twilight planet space night evening sleep symbol weather",
  "🌑": "new_moon nature twilight planet space night evening sleep dark eclipse shadow moon solar symbol weather",
  "🌒": "waxing_crescent_moon nature twilight planet space night evening sleep symbol weather",
  "🌓": "first_quarter_moon nature twilight planet space night evening sleep symbol weather",
  "🌔": "waxing_gibbous_moon nature night sky gray twilight planet space evening sleep symbol weather",
  "☀️": "sun weather nature brightness summer beach spring black bright rays space sunny sunshine",
  "🌤️": "sun_behind_small_cloud weather white",
  "⛅": "sun_behind_cloud weather nature cloudy morning fall spring partly sunny",
  "🌦️": "sun_behind_rain_cloud weather white",
  "🌈": "rainbow nature happy unicorn_face photo sky spring gay lgbt pride primary rain weather",
  "☁️": "cloud weather sky cloudy overcast",
  "⚡": "high_voltage thunder weather lightning bolt fast zap danger electric electricity sign thunderbolt speed",
  "🔥": "fire hot cook flame burn lit snapstreak tool remove",
  "❄️": "snowflake winter season cold weather christmas xmas snow snowing",
  "☃️": "snowman winter season cold weather christmas xmas frozen snow snowflakes snowing",
  "⛄": "snowman_without_snow winter season cold weather christmas xmas frozen without_snow frosty olaf",
  "🌊": "water_wave sea water wave nature tsunami disaster beach ocean waves weather",
  "💧": "droplet water drip faucet spring cold comic drop sweat weather",
  "🌪️": "tornado weather cyclone twister cloud whirlwind",
  "🌫️": "fog weather cloud",
  "👽": "alien ufo paul weird outer_space creature et extraterrestrial face fairy fantasy monster tale external",
  "🤖": "robot computer machine bot face monster",
  "🐶": "dog_face animal friend nature woof puppy pet faithful",
  "🐱": "cat_face animal meow nature pet kitten kitty",
  "🐭": "mouse_face animal nature cheese_wedge rodent",
  "🐹": "hamster animal nature face pet",
  "🐰": "rabbit_face animal nature pet spring magic bunny easter",
  "🦊": "fox animal nature face",
  "🐻": "bear animal nature wild face teddy",
  "🐼": "panda animal nature face",
  "🐨": "koala animal nature bear face marsupial",
  "🐯": "tiger_face animal cat danger wild nature roar cute",
  "🦁": "lion animal nature face leo zodiac",
  "🐮": "cow_face beef ox animal nature moo milk happy",
  "🐷": "pig_face animal oink nature head",
  "🐸": "frog animal nature croak toad face",
  "🐵": "monkey_face animal nature circus head",
  "🙈": "see_no_evil_monkey monkey animal nature haha blind covering eyes face forbidden gesture ignore mizaru not prohibited",
  "🙉": "hear_no_evil_monkey animal monkey nature covering deaf ears face forbidden gesture kikazaru not prohibited",
  "🙊": "speak_no_evil_monkey monkey animal nature omg covering face forbidden gesture hush iwazaru mouth mute not no speaking prohibited ignore",
  "🐔": "chicken animal cluck nature bird hen",
  "🐧": "penguin animal nature bird",
  "🐦": "bird animal nature fly tweet spring",
  "🐤": "baby_chick animal chicken bird yellow",
  "🦄": "unicorn animal nature mystical face",
  "🐴": "horse_face animal brown nature head",
  "🐝": "honeybee animal insect nature bug spring honey bee bumblebee",
  "🦋": "butterfly animal insect nature caterpillar pretty",
  "🐢": "turtle animal slow nature tortoise terrapin",
  "🐍": "snake animal evil nature hiss python bearer ophiuchus serpent zodiac",
  "🦖": "t_rex animal nature dinosaur tyrannosaurus extinct trex",
  "🐙": "octopus animal creature ocean sea nature beach",
  "🦈": "shark animal nature fish sea ocean jaws fins beach great white",
  "🐬": "dolphin animal nature fish sea ocean flipper fins beach",
  "🐳": "spouting_whale animal nature sea ocean cute face",
  "🐘": "elephant animal nature nose th circus",
  "🦒": "giraffe animal nature spots safari face",
  "🐄": "cow beef ox animal nature moo milk cow2 dairy",
  "🐑": "ewe animal nature wool shipit female lamb sheep",
  "🐓": "rooster animal nature chicken bird cock cockerel",
  "🦉": "owl animal nature bird hoot wise",
  "🌵": "cactus vegetable plant nature desert",
  "🌲": "evergreen_tree plant nature fir pine wood",
  "🌳": "deciduous_tree plant nature rounded shedding wood",
  "🌴": "palm_tree plant vegetable nature summer beach mojito tropical coconut",
  "🌱": "seedling plant nature grass lawn spring sprout sprouting young seed",
  "🌿": "herb vegetable plant medicine weed grass lawn crop leaf",
  "☘️": "shamrock vegetable plant nature irish clover trefoil",
  "🍀": "four_leaf_clover vegetable plant nature lucky irish ireland luck",
  "🌷": "tulip flowers plant nature summer spring flower",
  "🌹": "rose flowers valentines love spring flower plant red",
  "🌺": "hibiscus plant vegetable flowers beach flower",
  "🌸": "cherry_blossom nature plant spring flower pink sakura",
  "🌼": "blossom nature flowers yellow blossoming flower daisy flower plant",
  "🌻": "sunflower nature plant fall flower sun yellow",
  "🍏": "green_apple fruit nature delicious golden granny plant smith",
  "🍎": "red_apple fruit mac school delicious plant",
  "🍐": "pear fruit nature food plant",
  "🍊": "tangerine food fruit nature orange mandarin plant",
  "🍋": "lemon fruit nature citrus lemonade plant",
  "🍌": "banana fruit food monkey plant plantain",
  "🍉": "watermelon fruit food picnic summer plant",
  "🍇": "grapes fruit food wine grape plant",
  "🍓": "strawberry fruit food nature berry plant",
  "🫐": "blueberries fruit berry bilberry blue blueberry",
  "🍈": "melon fruit nature food cantaloupe honeydew muskmelon plant",
  "🍒": "cherries food fruit berries cherry plant red wild",
  "🍑": "peach fruit nature food bottom butt plant",
  "🥭": "mango fruit food tropical",
  "🍍": "pineapple fruit nature food plant",
  "🥥": "coconut fruit nature food palm cocoanut colada piña",
  "🥝": "kiwi_fruit fruit food chinese gooseberry kiwifruit",
  "🍅": "tomato fruit vegetable nature food plant",
  "🍆": "eggplant vegetable nature food aubergine phallic plant purple",
  "🥑": "avocado fruit food",
  "🥦": "broccoli fruit food vegetable cabbage wild",
  "🥕": "carrot vegetable food orange",
  "🌽": "ear_of_corn food vegetable plant cob maize maze",
  "🌶️": "hot_pepper food spicy chilli chili plant",
  "🍕": "pizza food party italy cheese pepperoni slice",
  "🍔": "hamburger meat fast food beef cheeseburger mcdonalds burger king",
  "🍟": "french_fries chips snack fast food potato mcdonald's",
  "🌭": "hot_dog food frankfurter america hotdog redhot sausage wiener",
  "🥪": "sandwich food lunch bread toast bakery cheese deli meat vegetables",
  "🌮": "taco food mexican",
  "🌯": "burrito food mexican wrap",
  "🍜": "steaming_bowl food japanese noodle chopsticks ramen noodles soup",
  "🍣": "sushi food fish japanese rice sashimi seafood",
  "🍰": "shortcake food dessert cake pastry piece slice strawberry sweet",
  "🎂": "birthday_cake food dessert cake candles celebration party pastry sweet",
  "🍩": "doughnut food dessert snack sweet donut breakfast",
  "🍪": "cookie food snack oreo chocolate sweet dessert biscuit chip",
  "🍫": "chocolate_bar food snack dessert sweet candy",
  "🍬": "candy snack dessert sweet lolly",
  "🍭": "lollipop food snack candy sweet dessert lollypop sucker",
  "☕": "hot_beverage beverage caffeine latte espresso coffee mug cafe chocolate drink steaming tea",
  "🍵": "teacup_without_handle drink bowl breakfast green british beverage cup matcha tea",
  "🧋": "bubble tea taiwan boba milk tea straw momi pearl tapioca",
  "🍺": "beer_mug relax beverage drink drunk party pub summer alcohol booze bar stein",
  "🍻": "clinking_beer_mugs relax beverage drink drunk party pub summer alcohol booze bar beers cheers clink drinks mug",
  "🥂": "clinking_glasses beverage drink party alcohol celebrate cheers wine champagne toast celebration clink glass",
  "🍷": "wine_glass drink beverage drunk alcohol booze bar red",
  "🍹": "tropical_drink beverage cocktail summer beach alcohol booze mojito bar fruit punch tiki vacation",
  "⚽": "soccer_ball sports football",
  "🏀": "basketball sports balls nba ball hoop orange",
  "🏈": "american_football sports balls nfl ball gridiron superbowl",
  "⚾": "baseball sports balls ball softball",
  "🎾": "tennis sports balls green ball racket racquet",
  "🏐": "volleyball sports balls ball game",
  "🏉": "rugby_football sports team ball league union",
  "🎱": "pool_8_ball pool hobby game luck magic 8ball billiard billiards cue eight snooker",
  "🏓": "ping_pong sports pingpong ball bat game paddle table tennis",
  "🏸": "badminton sports birdie game racquet shuttlecock",
  "🥊": "boxing_glove sports fighting",
  "🎮": "video_game play console ps4 controller entertainment gamepad playstation u wii xbox",
  "🎧": "headphone music score gadgets activity earbud earphone earphones entertainment headphones ipod",
  "🎸": "guitar music instrument acoustic guitar activity bass electric entertainment rock",
  "🎹": "musical_keyboard piano instrument compose activity entertainment music",
  "🎨": "artist_palette design paint draw colors activity art entertainment museum painting improve",
  "🎬": "clapper_board movie film record activity clapboard director entertainment slate",
  "📸": "camera_with_flash photography gadgets photo video snapshots",
  "🎤": "microphone sound music pa sing talkshow activity entertainment karaoke mic singing",
  "🎯": "direct_hit game play bar target bullseye activity archery bull dart darts entertainment eye",
  "🎲": "game_die dice random tabletop play luck entertainment gambling",
  "🧩": "puzzle_piece interlocking puzzle piece clue jigsaw",
  "🚗": "automobile red transportation vehicle car side",
  "🚕": "taxi uber vehicle cars transportation new side taxicab york",
  "🚌": "bus car vehicle transportation school",
  "✈️": "airplane vehicle transportation flight fly aeroplane plane",
  "🚁": "helicopter transportation vehicle fly",
  "⛵": "sailboat ship summer transportation water sailing boat dinghy resort sea vehicle yacht",
  "🚲": "bicycle bike sports exercise hipster push vehicle",
  "🏍️": "motorcycle race sports fast motorbike racing",
  "🚂": "locomotive transportation vehicle train engine railway steam",
  "🗺️": "world_map location direction travel",
  "🏔️": "snow_capped_mountain photo nature environment winter cold",
  "🏖️": "beach_with_umbrella weather summer sunny sand mojito",
  "🏝️": "desert_island photo tropical mojito",
  "🎡": "ferris_wheel photo carnival londoneye activity amusement big entertainment fairground observation park",
  "🎢": "roller_coaster carnival playground photo fun activity amusement entertainment park rollercoaster theme",
  "🎪": "circus_tent festival carnival party activity big entertainment top",
  "💎": "gem_stone blue ruby diamond jewelry gemstone jewel romance",
  "🔔": "bell sound notification christmas xmas chime liberty ringer wedding",
  "🎵": "musical_note score tone sound activity beamed eighth entertainment music notes pair quavers",
  "🎶": "musical_notes music score activity entertainment multiple note singing",
  "💡": "light_bulb light electricity idea comic electric",
  "🔦": "flashlight dark camping sight night electric light tool torch",
  "🏆": "trophy win award contest place ftw ceremony championship prize winner winners",
  "🏅": "sports_medal award winning gold winner",
  "🎖️": "military_medal award winning army celebration decoration medallion",
  "🎗️": "reminder_ribbon sports cause support awareness celebration",
  "🎀": "ribbon decoration pink girl bowtie bow celebration",
  "🎁": "wrapped_gift present birthday christmas xmas box celebration entertainment",
  "🎈": "balloon party celebration birthday circus activity entertainment red",
  "🎉": "party_popper party congratulations birthday magic circus celebration tada activity entertainment hat hooray",
  "🎊": "confetti_ball festival party birthday circus activity celebration entertainment",
  "🪩": "mirror ball disco dance party glitter",
  "📱": "mobile_phone technology apple gadgets dial cell communication iphone smartphone telephone responsive_design",
  "💻": "laptop technology screen display monitor computer desktop notebook pc personal",
  "⌚": "watch time accessories apple clock timepiece wrist wristwatch",
  "📷": "camera gadgets photography digital entertainment photo video",
  "🔑": "key lock door password gold",
  "💰": "money_bag dollar payment coins sale cream moneybag moneybags rich",
  "💸": "money_with_wings dollar bills payment sale bank banknote bill fly flying losing note",
  "📝": "memo write documents stationery pencil paper writing legal exam quiz test study compose communication document memorandum note documentation",
  "✏️": "pencil stationery write paper writing school study lead pencil2 typos",
  "📌": "pushpin stationery mark here location pin tack thumb",
  "📎": "paperclip documents stationery clippy",
  "🔒": "locked security password padlock closed lock private privacy",
  "🔓": "unlocked privacy security lock open padlock unlock",
  "⏰": "alarm_clock time wake morning",
  "⌛": "hourglass_done time clock oldschool limit exam quiz test sand timer",
  "🧭": "compass magnetic navigation orienteering",
  "🚙": "sport_utility_vehicle transportation vehicle blue campervan car motorhome recreational rv",
  "🚎": "trolleybus bart transportation vehicle bus electric bus tram trolley",
  "🏎️": "racing_car sports race fast formula f1 one",
  "🚓": "police_car vehicle cars transportation law legal enforcement cop patrol side",
  "🚑": "ambulance health 911 hospital vehicle",
  "🚒": "fire_engine transportation cars vehicle department truck",
  "🚐": "minibus vehicle car transportation bus minivan mover people",
  "🛻": "pickup truck car transportation vehicle",
  "🚚": "delivery_truck cars transportation vehicle resources",
  "🚛": "articulated_lorry vehicle cars transportation express green semi truck",
  "🚜": "tractor vehicle car farming agriculture farm",
  "🛵": "motor_scooter vehicle vespa sasha bike cycle",
  "🛺": "auto_rickshaw move transportation tuk",
  "🛴": "kick_scooter vehicle kick razor",
  "🚨": "police_car_light police ambulance 911 emergency alert error pinged law legal beacon cars car’s emergency light flashing revolving rotating siren vehicle warning",
  "🚔": "oncoming_police_car vehicle law legal enforcement 911 front of 🚓 cop",
  "🚍": "oncoming_bus vehicle transportation front",
  "🚘": "oncoming_automobile car vehicle transportation front",
  "🚖": "oncoming_taxi vehicle cars uber front taxicab",
  "🛫": "airplane_departure airport flight landing aeroplane departures off plane taking vehicle",
  "🛬": "airplane_arrival airport flight boarding aeroplane arrivals arriving landing plane vehicle",
  "🛩️": "small_airplane flight transportation fly vehicle aeroplane plane",
  "🚆": "train transportation vehicle diesel electric passenger railway regular train2",
  "🚇": "metro transportation blue-square mrt underground tube subway train vehicle",
  "🚈": "light_rail transportation vehicle railway",
  "🚉": "station transportation vehicle public platform railway train",
  "🚊": "tram transportation vehicle trolleybus",
  "🚝": "monorail transportation vehicle",
  "🚞": "mountain_railway transportation vehicle car funicular train",
  "🚋": "tram_car transportation vehicle carriage public travel train trolleybus",
  "🚃": "railway_car transportation vehicle carriage electric railcar railroad train tram trolleybus wagon",
  "🚄": "high_speed_train transportation vehicle bullettrain railway shinkansen side",
  "🚅": "bullet_train transportation vehicle speed fast public travel bullettrain front high nose railway shinkansen",
  "⛴️": "ferry boat ship yacht passenger",
  "🛳️": "passenger_ship yacht cruise ferry vehicle",
  "🚤": "speedboat ship transportation vehicle summer boat motorboat powerboat",
  "🛶": "canoe boat paddle water ship",
  "⚓": "anchor ship ferry sea boat admiralty fisherman pattern tool",
  "⛽": "fuel_pump gas station petroleum diesel fuelpump petrol",
  "🚧": "construction wip progress caution warning barrier black roadwork sign striped yellow work_in_progress",
  "🚦": "vertical_traffic_light transportation driving semaphore signal",
  "🚥": "horizontal_traffic_light transportation signal",
  "🗽": "statue_of_liberty american newyork new york",
  "🗼": "tokyo_tower photo japanese eiffel red",
  "🏰": "castle building royalty history european turrets",
  "🏯": "japanese_castle photo building fortress",
  "🏟️": "stadium photo place sports concert venue grandstand sport",
  "⛲": "fountain photo summer water fresh feature park",
  "⛱️": "umbrella_on_ground weather summer beach parasol rain sun",
  "🏜️": "desert photo warm saharah",
  "🌋": "volcano photo nature disaster eruption mountain weather",
  "🗻": "mount_fuji photo mountain nature japanese capped san snow",
  "⛰️": "mountain photo nature environment",
  "🏕️": "camping photo outdoors tent campsite",
  "⛺": "tent photo camping outdoors",
  "🏠": "house building home",
  "🏡": "house_with_garden home plant nature building tree",
  "🏘️": "houses buildings photo building group house",
  "🏚️": "derelict_house abandon evict broken building abandoned haunted old",
  "🏗️": "building_construction wip working progress crane architectural",
  "🏭": "factory building industry pollution smoke industrial smog",
  "🏢": "office_building building bureau work city high rise",
  "🏬": "department_store building shopping mall center shops",
  "🏣": "japanese_post_office building envelope communication japan mark postal",
  "🏤": "post_office building email european",
  "🏥": "hospital building health surgery doctor cross emergency medical medicine red room",
  "🏦": "bank building money sales cash business enterprise bakkureru bk branch",
  "🏨": "hotel building accomodation checkin accommodation h",
  "🏪": "convenience_store building shopping groceries corner e eleven® hour kwik mart shop",
  "🏫": "school building student education learn teach clock elementary high middle tower",
  "🏩": "love_hotel like affection dating building heart hospital",
  "💒": "wedding love like affection couple marriage bride groom activity chapel church heart romance",
  "🏛️": "classical_building art culture history",
  "⛪": "church building religion christ christian cross",
  "🕌": "mosque islam worship minaret domed muslim religion roof",
  "🕍": "synagogue judaism worship temple jewish jew religion synagog",
  "🛕": "hindu_temple religion",
  "🕋": "kaaba mecca mosque islam muslim religion",
  "⛩️": "shinto_shrine temple japan kyoto kami michi no religion",
  "🥎": "softball sports balls ball game glove sport underarm",
  "🥏": "flying_disc sports frisbee ultimate game golf sport",
  "🪀": "yo_yo toy fluctuate yoyo",
  "🏒": "ice_hockey sports game puck stick",
  "🏑": "field_hockey sports ball game stick",
  "🥍": "lacrosse sports ball stick game goal sport",
  "🏏": "cricket_game sports ball bat field",
  "🥅": "goal_net sports catch",
  "⛳": "flag_in_hole sports business flag hole summer golf",
  "🪁": "kite wind fly soar toy",
  "🏹": "bow_and_arrow sports archer archery sagittarius tool zodiac",
  "🎣": "fishing_pole food hobby summer entertainment fish rod",
  "🤿": "diving_mask sport ocean scuba snorkeling",
  "🥋": "martial_arts_uniform judo karate taekwondo",
  "🎽": "running_shirt play pageant athletics marathon sash singlet",
  "🛹": "skateboard board skate",
  "🛼": "roller skate footwear sports derby inline",
  "🛷": "sled sleigh luge toboggan sledge",
  "⛸️": "ice_skate sports skating",
  "🥌": "curling_stone sports game rock",
  "🎿": "skis sports winter cold snow boot ski skiing",
  "⛷️": "skier sports winter snow ski",
  "🏂": "snowboarder sports winter ski snow snowboard snowboarding",
  "🪂": "parachute fly glide hang parasail skydive",
  "🏋️": "person_lifting_weights sports training exercise bodybuilder gym lifter weight weightlifter workout",
  "🤸": "person_cartwheeling sport gymnastic cartwheel doing gymnast gymnastics",
  "⛹️": "person_bouncing_ball sports human basketball player",
  "🤺": "person_fencing sports fencing sword fencer",
  "🤾": "person_playing_handball sport ball",
  "🏌️": "person_golfing sports business ball club golf golfer",
  "🏇": "horse_racing animal betting competition gambling luck jockey race racehorse",
  "🧘": "person_in_lotus_position meditate meditation serenity yoga",
  "🏄": "person_surfing sport sea surf surfer",
  "🏊": "person_swimming sport pool swim swimmer",
  "🤽": "person_playing_water_polo sport",
  "🚣": "person_rowing_boat sport move paddles rowboat vehicle",
  "🧗": "person_climbing sport bouldering climber rock",
  "🚵": "person_mountain_biking bicycle bike cyclist sport move bicyclist biker",
  "🚴": "person_biking bicycle bike cyclist sport move bicyclist",
  "🥇": "1st_place_medal award winning first gold",
  "🥈": "2nd_place_medal award second silver",
  "🥉": "3rd_place_medal award third bronze",
  "🖥️": "desktop_computer technology computing screen imac",
  "🖨️": "printer paper ink computer",
  "⌨️": "keyboard technology computer type input text",
  "🖱️": "computer_mouse click button three",
  "💽": "computer_disk technology record data disk 90s entertainment minidisc minidisk optical",
  "💾": "floppy_disk oldschool technology save 90s 80s computer",
  "💿": "optical_disk technology dvd disk disc 90s cd compact computer rom",
  "📀": "dvd cd disk disc computer entertainment optical rom video",
  "📲": "mobile_phone_with_arrow iphone incoming call calling cell communication left pointing receive rightwards telephone",
  "☎️": "telephone technology communication dial black phone rotary",
  "📞": "telephone_receiver technology communication dial call handset phone",
  "📟": "pager bbcall oldschool 90s beeper bleeper communication",
  "📠": "fax_machine communication technology facsimile",
  "📺": "television technology program oldschool show entertainment tv video",
  "📻": "radio communication music podcast program digital entertainment video wireless",
  "🎙️": "studio_microphone sing recording artist talkshow mic music podcast",
  "🎚️": "level_slider scale music",
  "🎛️": "control_knobs dial music",
  "⏱️": "stopwatch time deadline clock",
  "⏲️": "timer_clock alarm",
  "🕰️": "mantelpiece_clock time",
  "⏳": "hourglass_not_done oldschool time countdown flowing sand timer",
  "📡": "satellite_antenna communication future radio space dish signal",
  "🔋": "battery power energy sustain aa phone",
  "🔌": "electric_plug charger power ac adaptor cable electricity",
  "🕯️": "candle fire wax light",
  "🧯": "fire_extinguisher quench extinguish",
  "🛢️": "oil_drum barrell",
  "💵": "dollar_banknote money sales bill currency american bank banknotes note sign",
  "☺️": "smiling_face face blush massage happiness happy outlined pleased relaxed smile smiley white",
  "☹️": "frowning_face face sad upset frown megafrown unhappy white",
  "👺": "goblin red evil mask monster scary creepy japanese_goblin creature face fairy fantasy long nose tale tengu",
  "👻": "ghost halloween spooky scary creature disappear face fairy fantasy ghoul monster tale",
  "👾": "alien_monster game arcade play creature extraterrestrial face fairy fantasy invader retro space tale ufo video",
  "😺": "grinning_cat animal cats happy smile face mouth open smiley smiling",
  "😸": "grinning_cat_with_smiling_eyes animal cats smile eye face grin happy",
  "😹": "cat_with_tears_of_joy animal cats haha happy tears face laughing tear",
  "😻": "smiling_cat_with_heart_eyes animal love like affection cats valentines heart eye face loving cat shaped smile",
  "😼": "cat_with_wry_smile animal cats smirk face ironic smirking",
  "😽": "kissing_cat animal cats kiss closed eye eyes face",
  "🙀": "weary_cat animal cats munch scared scream face fear horror oh screaming surprised",
  "😿": "crying_cat animal tears weep sad cats upset cry face sad cat tear",
  "😾": "pouting_cat animal cats face grumpy",
  "💌": "love_letter email like affection envelope valentines heart mail note romance",
  "🖕": "middle_finger hand fingers rude middle flipping bird body dito extended fu medio middle finger reversed",
  "✍️": "writing_hand lower_left_ballpoint_pen stationery write compose body",
  "🤳": "selfie camera phone arm hand",
  "🦾": "mechanical_arm accessibility body prosthetic",
  "🦿": "mechanical_leg accessibility body prosthetic",
  "👂": "ear face hear sound listen body ears hearing listening nose",
  "🦻": "ear_with_hearing_aid accessibility body hard",
  "👃": "nose smell sniff body smelling sniffing stinky",
  "🦷": "tooth teeth dentist body",
  "🦴": "bone skeleton body",
  "👶": "baby child boy girl toddler newborn young",
  "🧒": "child gender-neutral young boy gender girl inclusive neutral person unspecified",
  "👦": "boy man male guy teenager child young",
  "👧": "girl female woman teenager child maiden virgin virgo young zodiac",
  "🧑": "person gender-neutral adult female gender inclusive male man men neutral unspecified woman women",
  "👱": "person_blond_hair hairstyle blonde haired man",
  "👨": "man mustache father dad guy classy sir moustache adult male men",
  "🧔": "man_beard person bewhiskered bearded",
  "👩": "woman female girls lady adult women yellow",
  "🧓": "older_person human elder senior gender-neutral adult female gender male man men neutral old unspecified woman women",
  "👴": "old_man human male men old elder senior adult elderly grandpa older",
  "👵": "old_woman human female women lady old elder senior adult elderly grandma nanna older",
  "🙍": "person_frowning worried frown gesture sad woman",
  "🙎": "person_pouting upset blank face fed gesture look up",
  "🙅": "person_gesturing_no decline arms deal denied face forbidden gesture good halt hand not ok prohibited stop x",
  "🙆": "person_gesturing_ok agree ballerina face gesture hand hands head",
  "💁": "person_tipping_hand information attendant bellhop concierge desk female flick girl hair help sassy woman women",
  "🙋": "person_raising_hand question answering gesture happy one raised up",
  "🧏": "deaf_person accessibility ear hear",
  "🙇": "person_bowing respectiful apology bow boy cute deeply dogeza gesture man massage respect sorry thanks",
  "🤦": "person_facepalming disappointed disbelief exasperation face facepalm head hitting palm picard smh",
  "🤷": "person_shrugging regardless doubt ignorance indifference shrug shruggie ¯\\",
  "👮": "police_officer cop law policeman policewoman",
  "🕵️": "detective human spy eye or private sleuth",
  "💂": "guard protect british guardsman",
  "👷": "construction_worker labor build builder face hard hat helmet safety add_ci update_ci",
  "🤴": "prince boy man male crown royal king fairy fantasy men tale",
  "👸": "princess girl woman female blond crown royal queen blonde fairy fantasy tale tiara women",
  "👳": "person_wearing_turban headdress arab man muslim sikh",
  "👲": "man_with_skullcap male boy chinese asian cap gua hat mao person pi",
  "🧕": "woman_with_headscarf female hijab mantilla tichel",
  "🤵": "man_in_tuxedo couple marriage wedding groom male men person suit",
  "👰": "bride_with_veil couple marriage wedding woman bride person",
  "🤰": "pregnant_woman baby female pregnancy pregnant lady women",
  "🤱": "breast_feeding nursing baby breastfeeding child female infant milk mother woman women",
  "👼": "baby_angel heaven wings halo cherub cupid face fairy fantasy putto tale",
  "🎅": "santa_claus festival man male xmas father christmas activity celebration men nicholas saint sinterklaas",
  "🤶": "mrs_claus woman female xmas mother christmas activity celebration mrs. santa women",
  "🦸": "superhero marvel fantasy good hero heroine superpower superpowers",
  "🦹": "supervillain marvel bad criminal evil fantasy superpower superpowers villain",
  "🧙": "mage magic fantasy sorcerer sorceress witch wizard",
  "🧚": "fairy wings magical fantasy oberon puck titania",
  "🧛": "vampire blood twilight dracula fantasy undead",
  "🧜": "merperson sea fantasy merboy mergirl mermaid merman merwoman",
  "🧝": "elf magical ears fantasy legolas pointed",
  "🧞": "genie magical wishes djinn djinni fantasy jinni",
  "🧟": "zombie dead fantasy undead walking",
  "💆": "person_getting_massage relax face head massaging salon spa",
  "💇": "person_getting_haircut hairstyle barber beauty cutting hair hairdresser parlor",
  "🚶": "person_walking move hike pedestrian walk walker",
  "🧍": "person_standing still stand",
  "🧎": "person_kneeling pray respectful kneel",
  "🏃": "person_running move exercise jogging marathon run runner workout",
  "💃": "woman_dancing female girl woman fun dance dancer dress red salsa women",
  "🕺": "man_dancing male boy fun dancer dance disco men",
  "🕴️": "man_in_suit_levitating suit business levitate hover jump boy hovering jabsco male men person rude walt",
  "👯": "people_with_bunny_ears perform costume dancer dancing ear partying wearing women",
  "🧖": "person_in_steamy_room relax spa hamam sauna steam steambath",
  "🤼": "people_wrestling sport wrestle wrestler wrestlers",
  "🤹": "person_juggling performance balance juggle juggler multitask skill",
  "🛀": "person_taking_bath clean shower bathroom bathing bathtub hot",
  "🛌": "person_in_bed bed rest accommodation hotel sleep sleeping",
  "👭": "women_holding_hands pair friendship couple love like female people human date hand hold lesbian lgbt pride two woman",
  "👫": "woman_and_man_holding_hands pair people human love date dating like affection valentines marriage couple female hand heterosexual hold male men straight women",
  "👬": "men_holding_hands pair couple love like bromance friendship people human date gay hand hold lgbt male man pride two",
  "💏": "kiss pair valentines love like dating marriage couple couplekiss female gender heart kissing male man men neutral romance woman women",
  "💑": "couple_with_heart pair love like affection human dating valentines marriage female gender loving male man men neutral romance woman women",
  "👪": "family home parents child mom dad father mother people human boy female male man men woman women",
  "🗣️": "speaking_head user person human sing say talk face mansplaining shout shouting silhouette speak",
  "👤": "bust_in_silhouette user person human shadow",
  "👥": "busts_in_silhouette user person human group team bust people shadows silhouettes two users contributors",
  "👣": "footprints feet tracking walking beach body clothing footprint footsteps print tracks",
  "🐒": "monkey animal nature banana circus cheeky",
  "🦍": "gorilla animal nature circus",
  "🦧": "orangutan animal ape",
  "🐕": "dog animal nature friend doge pet faithful dog2 doggo",
  "🦮": "guide_dog animal blind accessibility eye seeing",
  "🐩": "poodle dog animal 101 nature pet miniature standard toy",
  "🐺": "wolf animal nature wild face",
  "🦝": "raccoon animal nature curious face sly",
  "🐈": "cat animal meow pet cats cat2 domestic feline housecat",
  "🐅": "tiger animal nature roar bengal tiger2",
  "🐆": "leopard animal nature african jaguar",
  "🐎": "horse animal gamble luck equestrian galloping racehorse racing speed",
  "🦓": "zebra animal nature stripes safari face stripe",
  "🦌": "deer animal nature horns venison buck reindeer stag",
  "🐂": "ox animal cow beef bull bullock oxen steer taurus zodiac",
  "🐃": "water_buffalo animal nature ox cow domestic",
  "🐖": "pig animal nature hog pig2 sow",
  "🐗": "boar animal nature pig warthog wild",
  "🐽": "pig_nose animal oink face snout",
  "🐏": "ram animal sheep nature aries male zodiac",
  "🐐": "goat animal nature capricorn zodiac",
  "🐪": "camel animal hot desert hump arabian bump dromedary one",
  "🐫": "two_hump_camel animal nature hot desert hump asian bactrian bump",
  "🦙": "llama animal nature alpaca guanaco vicuña wool",
  "🦏": "rhinoceros animal nature horn rhino",
  "🦛": "hippopotamus animal nature hippo",
  "🐁": "mouse animal nature rodent dormouse mice mouse2",
  "🐀": "rat animal mouse rodent",
  "🐇": "rabbit animal nature pet magic spring bunny rabbit2",
  "🐿️": "chipmunk animal nature rodent squirrel",
  "🦔": "hedgehog animal nature spiny face",
  "🦇": "bat animal nature blind vampire batman",
  "🦥": "sloth animal lazy slow",
  "🦦": "otter animal fishing playful",
  "🦨": "skunk animal smelly stink",
  "🦘": "kangaroo animal nature australia joey hop marsupial jump roo",
  "🦡": "badger animal nature honey pester",
  "🐾": "paw_prints animal tracking footprints dog cat pet feet kitten print puppy",
  "🦃": "turkey animal bird thanksgiving wild",
  "🐣": "hatching_chick animal chicken egg born baby bird",
  "🐥": "front_facing_baby_chick animal chicken baby bird hatched standing",
  "🕊️": "dove animal bird fly peace",
  "🦅": "eagle animal nature bird bald",
  "🦆": "duck animal nature bird mallard",
  "🦢": "swan animal nature bird cygnet duckling ugly",
  "🦩": "flamingo animal flamboyant tropical",
  "🦚": "peacock animal nature peahen bird ostentatious proud",
  "🦜": "parrot animal nature bird pirate talk",
  "🐊": "crocodile animal nature reptile lizard alligator croc",
  "🦎": "lizard animal nature reptile gecko",
  "🐲": "dragon_face animal myth nature chinese green fairy head tale",
  "🐉": "dragon animal myth nature chinese green fairy tale",
  "🦕": "sauropod animal nature dinosaur brachiosaurus brontosaurus diplodocus extinct",
  "🐋": "whale animal nature sea ocean whale2",
  "🐟": "fish animal food nature freshwater pisces zodiac",
  "🐠": "tropical_fish animal swim ocean beach nemo blue yellow",
  "🐡": "blowfish animal nature food sea ocean fish fugu pufferfish",
  "🐚": "spiral_shell nature sea beach seashell",
  "🐌": "snail slow animal shell garden slug",
  "🐛": "bug animal insect nature worm caterpillar",
  "🐜": "ant animal insect nature bug",
  "🐞": "lady_beetle animal insect nature ladybug bug ladybird",
  "🦗": "cricket animal chirp grasshopper insect orthoptera",
  "🕷️": "spider animal arachnid insect",
  "🕸️": "spider_web animal insect arachnid silk cobweb spiderweb",
  "🦂": "scorpion animal arachnid scorpio scorpius zodiac",
  "🦟": "mosquito animal nature insect malaria disease fever pest virus",
  "🦠": "microbe amoeba bacteria germs virus covid cell coronavirus germ microorganism",
  "💐": "bouquet flowers nature spring flower plant romance",
  "💮": "white_flower japanese spring blossom cherry doily done paper stamp well",
  "🏵️": "rosette flower decoration military plant",
  "🥀": "wilted_flower plant nature flower rose dead drooping",
  "🌾": "sheaf_of_rice nature plant crop ear farming grain wheat",
  "🍁": "maple_leaf nature plant vegetable ca fall canada canadian falling",
  "🍂": "fallen_leaf nature plant vegetable leaves autumn brown fall falling",
  "🍃": "leaf_fluttering_in_wind nature plant tree vegetable grass lawn spring blow flutter green leaves",
  "🥔": "potato food tuber vegatable starch baked idaho vegetable",
  "🥒": "cucumber fruit food pickle gherkin vegetable",
  "🥬": "leafy_green food vegetable plant bok choy cabbage kale lettuce chinese cos greens romaine",
  "🧄": "garlic food spice cook flavoring plant vegetable",
  "🧅": "onion cook food spice flavoring plant vegetable",
  "🍄": "mushroom plant vegetable fungus shroom toadstool",
  "🥜": "peanuts food nut nuts peanut vegetable",
  "🌰": "chestnut food squirrel acorn nut plant",
  "🍞": "bread food wheat breakfast toast loaf",
  "🥐": "croissant food bread french breakfast crescent roll",
  "🥖": "baguette_bread food bread french france bakery",
  "🥨": "pretzel food bread twisted germany bakery soft twist",
  "🥯": "bagel food bread bakery schmear jewish_bakery breakfast cheese cream",
  "🥞": "pancakes food breakfast flapjacks hotcakes brunch crêpe crêpes hotcake pancake",
  "🧇": "waffle food breakfast brunch indecisive iron",
  "🧀": "cheese_wedge food chadder swiss",
  "🍖": "meat_on_bone good food drumstick barbecue bbq manga",
  "🍗": "poultry_leg food meat drumstick bird chicken turkey bone",
  "🥩": "cut_of_meat food cow meat cut chop lambchop porkchop steak",
  "🥓": "bacon food breakfast pork pig meat brunch rashers",
  "🥙": "stuffed_flatbread food flatbread stuffed gyro mediterranean doner falafel kebab pita sandwich shawarma",
  "🧆": "falafel food mediterranean chickpea falfel meatball",
  "🥚": "egg food chicken breakfast easter_egg",
  "🍳": "cooking food breakfast kitchen egg skillet fried frying pan",
  "🥘": "shallow_pan_of_food food cooking casserole paella skillet curry",
  "🍲": "pot_of_food food meat soup hot pot bowl stew",
  "🥣": "bowl_with_spoon food breakfast cereal oatmeal porridge congee tableware",

  // ---- keywords for the additional emoji set above ----
  "👓": "glasses eyewear nerd",
  "🕶️": "sunglasses cool shades",
  "🥽": "goggles swim ski safety",
  "🥼": "lab coat doctor scientist",
  "🦺": "safety vest construction",
  "👔": "necktie formal suit",
  "👕": "tshirt shirt casual",
  "👖": "jeans pants trousers",
  "🧣": "scarf winter cozy",
  "🧤": "gloves winter mittens",
  "🧥": "coat jacket winter",
  "🧦": "socks feet",
  "👗": "dress clothing",
  "👘": "kimono robe",
  "🥻": "sari clothing",
  "👙": "bikini swimsuit beach",
  "👚": "blouse top clothing",
  "👛": "purse wallet money",
  "👜": "handbag purse fashion",
  "💼": "briefcase work business",
  "🛍️": "shopping bags mall",
  "🎓": "graduation cap school degree",
  "🎩": "top hat fancy magic",
  "🧢": "cap baseball hat",
  "⛑️": "rescue helmet safety",
  "💄": "lipstick makeup beauty",
  "👞": "shoe mens dress shoe",
  "👟": "sneaker shoe running",
  "🥾": "hiking boot shoe",
  "👠": "high heel shoe fashion",
  "👡": "sandal shoe summer",
  "👢": "boot shoe winter",
  "🩰": "ballet flat shoe dance",
  "🔨": "hammer tool build",
  "🪓": "axe tool chop",
  "⛏️": "pickaxe tool mine",
  "🪚": "saw tool cut",
  "🔧": "wrench tool fix",
  "🔩": "nut bolt tool",
  "⚙️": "gear settings mechanism",
  "🪤": "trap mousetrap",
  "🧲": "magnet attract",
  "🪒": "razor shave",
  "🧽": "sponge clean",
  "🧴": "lotion bottle soap",
  "🪥": "toothbrush clean teeth",
  "🧷": "safety pin",
  "🧹": "broom sweep clean",
  "🪣": "bucket clean",
  "🧺": "basket laundry",
  "🧻": "toilet paper roll",
  "🪞": "mirror reflection",
  "🛁": "bathtub bath",
  "🚿": "shower bath",
  "🚽": "toilet bathroom",
  "🪑": "chair furniture sit",
  "🛋️": "couch sofa furniture",
  "🛏️": "bed sleep furniture",
  "🚪": "door entrance",
  "🪟": "window house",
  "🧳": "luggage suitcase travel",
  "🎒": "backpack school bag",
  "🎼": "sheet music notes",
  "🎻": "violin music instrument",
  "🎺": "trumpet music instrument",
  "🎷": "saxophone music instrument",
  "🪕": "banjo music instrument",
  "🥁": "drum music instrument",
  "♠️": "spade card suit poker",
  "♥️": "heart card suit poker",
  "♦️": "diamond card suit poker",
  "♣️": "club card suit poker",
  "🃏": "joker card wild",
  "🀄": "mahjong tile game",
  "🎴": "flower card game",
  "🧮": "abacus math calculate",
  "✅": "check mark done yes correct",
  "❌": "cross mark no wrong",
  "⚠️": "warning caution alert",
  "🚫": "no entry prohibited banned",
  "🛑": "stop sign octagon",
  "🔞": "no minors 18 plus",
  "➡️": "right arrow direction",
  "⬅️": "left arrow direction",
  "⬆️": "up arrow direction",
  "⬇️": "down arrow direction",
  "↗️": "up right arrow direction",
  "↘️": "down right arrow direction",
  "↙️": "down left arrow direction",
  "↖️": "up left arrow direction",
  "↩️": "back arrow reply undo",
  "↪️": "forward arrow redo",
  "🔄": "reload refresh sync arrows",
  "🔀": "shuffle arrows",
  "🔁": "repeat arrows loop",
  "🔂": "repeat one arrow loop",
  "▶️": "play button media",
  "⏸️": "pause button media",
  "⏭️": "next track media",
  "⏮️": "previous track media",
  "🔴": "red circle dot",
  "🟠": "orange circle dot",
  "🟡": "yellow circle dot",
  "🟢": "green circle dot",
  "🔵": "blue circle dot",
  "🟣": "purple circle dot",
  "⚫": "black circle dot",
  "⚪": "white circle dot",
  "🟥": "red square",
  "🟧": "orange square",
  "🟨": "yellow square",
  "🟩": "green square",
  "🟦": "blue square",
  "🟪": "purple square",
  "⬛": "black square",
  "⬜": "white square",
  "🆗": "ok button word",
  "🆕": "new button word",
  "🆓": "free button word",
  "🆒": "cool button word",
  "🆙": "up button word",
  "🔟": "keycap ten number",
  "⚖️": "balance scale justice",
  "♈": "aries zodiac ram sign",
  "♉": "taurus zodiac bull sign",
  "♊": "gemini zodiac twins sign",
  "♋": "cancer zodiac crab sign",
  "♌": "leo zodiac lion sign",
  "♍": "virgo zodiac maiden sign",
  "♎": "libra zodiac scales sign",
  "♏": "scorpio zodiac scorpion sign",
  "♐": "sagittarius zodiac archer sign",
  "♑": "capricorn zodiac goat sign",
  "♒": "aquarius zodiac water bearer sign",
  "♓": "pisces zodiac fish sign",
  "🇺🇳": "united nations flag world",
  "🏳️": "white flag surrender",
  "🏴": "black flag",
  "🏁": "checkered flag race finish",
  "🚩": "triangular flag marker",
  "🏳️‍🌈": "rainbow flag pride",
  "🇮🇳": "india flag country",
  "🇺🇸": "united states flag usa country",
  "🇬🇧": "united kingdom flag uk country",
  "🇨🇦": "canada flag country",
  "🇦🇺": "australia flag country",
  "🇯🇵": "japan flag country",
  "🇰🇷": "south korea flag country",
  "🇨🇳": "china flag country",
  "🇩🇪": "germany flag country",
  "🇫🇷": "france flag country",
  "🇮🇹": "italy flag country",
  "🇪🇸": "spain flag country",
  "🇧🇷": "brazil flag country",
  "🇷🇺": "russia flag country",
  "🇲🇽": "mexico flag country",
  "🇿🇦": "south africa flag country",
  "🇦🇪": "united arab emirates flag country",
  "🇸🇬": "singapore flag country",
};


let activeThreadUsername = null;
let threadPollInterval = null;
let typingPollInterval = null;
let typingSendThrottle = 0;
let threadOther = null;
let threadSettings = null;
let emojiPickerMode = { mode: 'compose', messageId: null };

function closeAllPopovers(except) {
  $$('.dropdown-menu, .picker-popover, .msg-action-panel').forEach((el) => {
    if (el === except) return;
    if (el.classList.contains('msg-action-panel')) el.remove();
    else el.classList.add('hidden');
  });
  $('#thread-tools-extra').classList.remove('open');
  $('#thread-tools-toggle').classList.remove('open');
}
document.addEventListener('click', (e) => {
  if (
    !e.target.closest(
      '.dropdown-menu, .picker-popover, .msg-action-panel, .conv-kebab-btn, .post-kebab-btn, #thread-menu-btn, #thread-emoji-btn, #thread-sticker-btn, .msg-actions-btn, #profile-more-btn, .custom-select-btn, #thread-tools-toggle, #thread-tools-extra'
    )
  ) {
    closeAllPopovers();
  }
});

function previewOf(m) {
  if (m.unsent) return 'This message was unsent.';
  if (m.kind === 'image') return m.body ? `📷 ${m.body}` : '📷 Photo';
  if (m.kind === 'gif') return m.body ? `GIF: ${m.body}` : 'GIF';
  if (m.kind === 'sticker') return `${m.sticker || '✨'} Sticker`;
  return m.body || '';
}

// ---- Conversation list ----
async function loadConversations() {
  const listEl = $('#conversations-list');
  const archivedListEl = $('#archived-list');
  const archivedSection = $('#archived-section');
  listEl.innerHTML = '<div class="empty-state" style="padding:30px 10px;">Loading…</div>';
  try {
    const data = await api('/messages/conversations');
    const active = data.items.filter((c) => !c.archived);
    const archived = data.items.filter((c) => c.archived);
    listEl.innerHTML = '';
    if (active.length === 0) {
      listEl.innerHTML = emptyState('i-signal', 'No transmissions yet — open someone\'s profile and hit Message.');
    } else {
      active.forEach((c) => listEl.appendChild(renderConversationRow(c)));
    }
    archivedSection.classList.toggle('hidden', archived.length === 0);
    $('#archived-count').textContent = archived.length;
    archivedListEl.innerHTML = '';
    archived.forEach((c) => archivedListEl.appendChild(renderConversationRow(c)));
  } catch (err) {
    listEl.innerHTML = emptyState('i-close', err.message);
  }
}

async function patchConvSettings(username, patch) {
  return api(`/messages/settings/${username}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

// A nickname is a per-viewer, private setting (the other person never sees
// it — see the nickname modal's own hint), so unlike disappearing messages
// or the chat theme it can't become a real system message both sides
// receive without leaking it. This drops the same-looking notice pill into
// just your own open thread, right now, so you still get the "this was
// applied" confirmation the request asked for — it's simply not persisted
// (a reload won't bring it back, same as it never went to the other side).
function injectLocalSystemMessage(text) {
  if (!activeThreadUsername) return;
  const el = $('#thread-messages');
  if (!el || el.querySelector('.empty-state')) return;
  const row = buildMessageRow({ id: `local-${Date.now()}`, kind: 'system', body: text });
  el.appendChild(row);
  el.scrollTop = el.scrollHeight;
}

function renderConversationRow(conv) {
  const tpl = $('#conversation-row-template').content.cloneNode(true);
  const row = tpl.querySelector('.conversation-row');
  row.classList.toggle('unread', conv.unread_count > 0);
  row.classList.toggle('active', conv.username === activeThreadUsername);
  const mainBtn = row.querySelector('.conversation-row-main');
  paintAvatar(row.querySelector('.conv-avatar'), conv);
  row.querySelector('.conv-name').textContent = conv.display_name;
  let preview = conv.last_preview || '';
  if (conv.last_from_me) preview = `You: ${preview}`;
  if (conv.muted) preview = `🔕 ${preview}`;
  row.querySelector('.conv-preview').textContent = preview;
  row.querySelector('.conv-pin-icon').classList.toggle('hidden', !conv.pinned);
  row.querySelector('.conv-unread-dot').classList.toggle('hidden', conv.unread_count === 0);
  const themeDot = row.querySelector('.conv-theme-dot');
  if (conv.theme) {
    const t = CHAT_THEMES.find((x) => x.id === conv.theme);
    themeDot.classList.remove('hidden');
    themeDot.style.background = t ? t.swatch : 'var(--accent)';
  } else {
    themeDot.classList.add('hidden');
  }
  mainBtn.addEventListener('click', () => { location.hash = `#/messages/${conv.username}`; });

  const kebabBtn = row.querySelector('.conv-kebab-btn');
  const menu = row.querySelector('.conv-menu');
  kebabBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = menu.classList.contains('hidden');
    closeAllPopovers();
    if (opening) menu.classList.remove('hidden');
  });

  menu.querySelector('.conv-menu-nickname').addEventListener('click', async (e) => {
    e.stopPropagation();
    menu.classList.add('hidden');
    const nick = await openNicknameModal(conv.real_display_name, conv.nickname || '');
    if (nick === null) return;
    await patchConvSettings(conv.username, { nickname: nick.trim() || null });
    loadConversations();
    if (activeThreadUsername === conv.username) {
      await fetchThread(conv.username, false);
      injectLocalSystemMessage(
        nick.trim() ? `You set ${conv.real_display_name}'s nickname to "${nick.trim()}".` : `You removed ${conv.real_display_name}'s nickname.`
      );
    }
  });
  const pinItem = menu.querySelector('.conv-menu-pin');
  pinItem.textContent = conv.pinned ? 'Unpin' : 'Pin';
  pinItem.addEventListener('click', async (e) => {
    e.stopPropagation();
    await patchConvSettings(conv.username, { pinned: !conv.pinned });
    menu.classList.add('hidden');
    loadConversations();
  });
  const muteItem = menu.querySelector('.conv-menu-mute');
  muteItem.textContent = conv.muted ? 'Unmute' : 'Mute';
  muteItem.addEventListener('click', async (e) => {
    e.stopPropagation();
    await patchConvSettings(conv.username, { muted: !conv.muted });
    menu.classList.add('hidden');
    loadConversations();
  });
  const archiveItem = menu.querySelector('.conv-menu-archive');
  archiveItem.textContent = conv.archived ? 'Unarchive' : 'Archive';
  archiveItem.addEventListener('click', async (e) => {
    e.stopPropagation();
    await patchConvSettings(conv.username, { archived: !conv.archived });
    menu.classList.add('hidden');
    loadConversations();
  });
  const deleteItem = menu.querySelector('.conv-menu-delete');
  deleteItem.addEventListener('click', async (e) => {
    e.stopPropagation();
    menu.classList.add('hidden');
    await deleteChat(conv.username, conv.real_display_name);
  });

  return row;
}

async function deleteChat(username, displayName) {
  const ok = await uiConfirm(`Delete this conversation with ${displayName}? It'll disappear from your inbox — it comes back only if they message you again.`, { title: 'Delete chat?', confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  try {
    await api(`/messages/with/${username}`, { method: 'DELETE' });
    if (activeThreadUsername === username) {
      location.hash = '#/messages';
      showThreadEmpty();
    }
    loadConversations();
  } catch (err) {
    showToast(err.message);
  }
}

$('#archived-toggle').addEventListener('click', () => $('#archived-list').classList.toggle('hidden'));

async function loadCommsUnreadCount() {
  try {
    const data = await api('/messages/unread-count');
    const badge = $('#comms-badge');
    if (data.unread_count > 0) {
      badge.textContent = data.unread_count > 9 ? '9+' : data.unread_count;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  } catch (err) {
    // non-critical
  }
}

// ---- Thread open / close ----
function showThreadEmpty() {
  activeThreadUsername = null;
  threadOther = null;
  threadSettings = null;
  $('#thread-empty').classList.remove('hidden');
  $('#thread-active').classList.add('hidden');
  $('.messages-shell').classList.remove('thread-is-open');
  if (threadPollInterval) { clearInterval(threadPollInterval); threadPollInterval = null; }
  stopTypingPoll();
}

async function openThread(username) {
  activeThreadUsername = username;
  lastThreadFingerprint = null;
  state.replyTarget = null;
  state.editTarget = null;
  $('#reply-preview-bar').classList.add('hidden');
  $('#edit-banner').classList.add('hidden');
  $('#thread-input').value = '';
  $('#thread-search-bar').classList.add('hidden');
  $('#thread-search-input').value = '';
  closeAllPopovers();
  $('#thread-empty').classList.add('hidden');
  $('#thread-active').classList.remove('hidden');
  $('.messages-shell').classList.add('thread-is-open');
  await fetchThread(username, true);
  if (threadPollInterval) clearInterval(threadPollInterval);
  threadPollInterval = setInterval(() => {
    if (parseHash().name === 'messages' && activeThreadUsername === username) fetchThread(username, false);
  }, 20000);
  startTypingWatch(username);
}

// ---- Screenshot notice (best-effort — see the caveat on the server route
// this calls). A browser page is never actually told "the user took a
// screenshot" the way a native app is; Print Screen is the one signal it
// *can* sometimes observe as an ordinary keydown, so that's what this
// listens for. It won't catch Mac shortcuts, phone screenshots, or any
// screen-recording/capture tool — there's no web API for those at all.
let lastScreenshotNoticeAt = 0;
document.addEventListener('keydown', async (e) => {
  if (!activeThreadUsername || !threadOther) return;
  if (e.key !== 'PrintScreen') return;
  const now = Date.now();
  if (now - lastScreenshotNoticeAt < 4000) return; // debounce a held/repeated key
  lastScreenshotNoticeAt = now;
  const username = activeThreadUsername;
  try {
    await api(`/messages/screenshot/${username}`, { method: 'POST' });
    if (activeThreadUsername === username) fetchThread(username, false);
  } catch (err) {
    // non-critical — a missed screenshot notice shouldn't surface an error
  }
});

// A full re-render (innerHTML = '') would blow away any open reaction/⋯
// menu and reset scroll position every single poll tick, even when
// nothing actually changed — that's what made the thread keep "jumping
// back down" and options menus vanish mid-click. So we fingerprint the
// fetched items and skip the re-render entirely when nothing changed.
let lastThreadFingerprint = null;

async function fetchThread(username, refreshList) {
  try {
    const data = await api(`/messages/with/${username}`);
    if (activeThreadUsername !== username) return;
    threadOther = data.other;
    threadSettings = data.settings;
    $('#thread-active').dataset.theme = (threadSettings && threadSettings.theme) || '';
    paintAvatar($('#thread-avatar'), data.other);
    $('#thread-name').textContent = (threadSettings && threadSettings.nickname) || data.other.display_name;
    renderPresence(data.other.last_active_at);
    $('#thread-menu-block').dataset.blocked = data.i_blocked_them ? '1' : '0';
    updateThreadMenuLabels();
    updateThreadBlockUI(data);
    renderPinnedBar(data.items);

    const fingerprint = JSON.stringify(data.items);
    const isFirstLoad = state.threadItems.length === 0;
    if (fingerprint !== lastThreadFingerprint) {
      lastThreadFingerprint = fingerprint;
      const el = $('#thread-messages');
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      state.threadItems = data.items;
      renderThreadMessages(data.items, { stickToBottom: nearBottom || isFirstLoad });
    } else {
      state.threadItems = data.items;
    }
    if (refreshList) {
      loadConversations();
      loadCommsUnreadCount();
    }
  } catch (err) {
    $('#thread-messages').innerHTML = emptyState('i-close', err.message);
  }
}

function renderPresence(ts) {
  const el = $('#thread-presence');
  if (!ts) { el.textContent = ''; el.classList.remove('online'); return; }
  if (Date.now() - ts < 60000) { el.textContent = 'Online'; el.classList.add('online'); }
  else { el.textContent = `Active ${timeAgo(ts)} ago`; el.classList.remove('online'); }
}

function updateThreadMenuLabels() {
  if (!threadSettings) return;
  $('#thread-menu-pin').textContent = threadSettings.pinned ? 'Unpin conversation' : 'Pin conversation';
  $('#thread-menu-mute').textContent = threadSettings.muted ? 'Unmute' : 'Mute';
  $('#chat-info-mute').textContent = threadSettings.muted ? 'Unmute' : 'Mute';
  $('#thread-menu-block').textContent = $('#thread-menu-block').dataset.blocked === '1' ? 'Unblock' : 'Block';
  $('#thread-menu-disappearing').textContent = threadSettings.disappearing ? 'Turn off disappearing messages' : 'Turn on disappearing messages';
}

function updateThreadBlockUI(data) {
  const notice = $('#thread-blocked-notice');
  const noticeText = $('#thread-blocked-notice-text');
  const unblockBtn = $('#thread-blocked-unblock-btn');
  const form = $('#thread-form');
  if (!data.blocked) {
    notice.classList.add('hidden');
    form.classList.remove('hidden');
    return;
  }
  form.classList.add('hidden');
  notice.classList.remove('hidden');
  if (data.i_blocked_them) {
    noticeText.textContent = `You blocked ${threadOther ? threadOther.display_name : 'this person'}. Unblock to send messages.`;
    unblockBtn.classList.remove('hidden');
  } else {
    noticeText.textContent = `You can't reply to this conversation.`;
    unblockBtn.classList.add('hidden');
  }
}

$('#thread-blocked-unblock-btn').addEventListener('click', async () => {
  if (!threadOther) return;
  try {
    await api(`/users/${threadOther.username}/block`, { method: 'POST' });
    fetchThread(threadOther.username, true);
  } catch (err) {
    showToast(err.message);
  }
});

$('#thread-menu-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const menu = $('#thread-menu');
  const opening = menu.classList.contains('hidden');
  closeAllPopovers();
  if (opening) menu.classList.remove('hidden');
});
$('#thread-menu-close').addEventListener('click', () => {
  $('#thread-menu').classList.add('hidden');
  location.hash = '#/messages';
});
$('#thread-menu-nickname').addEventListener('click', async () => {
  if (!threadOther) return;
  $('#thread-menu').classList.add('hidden');
  const nick = await openNicknameModal(threadOther.display_name, (threadSettings && threadSettings.nickname) || '');
  if (nick === null) return;
  threadSettings = await patchConvSettings(threadOther.username, { nickname: nick.trim() || null });
  $('#thread-name').textContent = threadSettings.nickname || threadOther.display_name;
  loadConversations();
  injectLocalSystemMessage(
    nick.trim() ? `You set ${threadOther.display_name}'s nickname to "${nick.trim()}".` : `You removed ${threadOther.display_name}'s nickname.`
  );
});
$('#thread-menu-theme').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#thread-menu').classList.add('hidden');
  updateThemeGridActive();
  const picker = $('#theme-picker');
  const opening = picker.classList.contains('hidden');
  closeAllPopovers();
  if (opening) picker.classList.remove('hidden');
});
$('#thread-menu-pin').addEventListener('click', async () => {
  if (!threadOther) return;
  threadSettings = await patchConvSettings(threadOther.username, { pinned: !(threadSettings && threadSettings.pinned) });
  updateThreadMenuLabels();
  $('#thread-menu').classList.add('hidden');
  loadConversations();
});
$('#thread-menu-mute').addEventListener('click', async () => {
  if (!threadOther) return;
  threadSettings = await patchConvSettings(threadOther.username, { muted: !(threadSettings && threadSettings.muted) });
  updateThreadMenuLabels();
  $('#thread-menu').classList.add('hidden');
  loadConversations();
});
$('#thread-menu-disappearing').addEventListener('click', async () => {
  if (!threadOther) return;
  const wasOn = threadSettings && threadSettings.disappearing;
  threadSettings = await patchConvSettings(threadOther.username, { disappearing: !wasOn });
  updateThreadMenuLabels();
  $('#thread-menu').classList.add('hidden');
  // The server drops a real in-thread system message for this one (both
  // sides see it, since it has a real effect on the other person's copy of
  // your messages) — refetch so it shows up right away instead of a toast.
  fetchThread(threadOther.username, false);
});
$('#thread-menu-delete').addEventListener('click', async () => {
  if (!threadOther) return;
  $('#thread-menu').classList.add('hidden');
  await deleteChat(threadOther.username, threadOther.display_name);
});
$('#thread-back-btn').addEventListener('click', () => {
  location.hash = '#/messages';
});

// Chat info panel -- tapping the thread header's name/avatar opens this
// instead of jumping straight to the other person's profile. Shows both
// people (their card links to their profile, yours links to your own), a
// small curated set of actions rather than the full "..." menu, and the
// images shared in this conversation so far.
function renderChatInfoMedia() {
  const grid = $('#chat-info-media-grid');
  grid.innerHTML = '';
  const media = (state.threadItems || []).filter((m) => !m.unsent && m.kind === 'image' && m.image_url);
  if (media.length === 0) {
    grid.innerHTML = emptyState('i-image', 'No shared media yet.');
    return;
  }
  media.slice().reverse().forEach((m) => {
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'chat-info-media-item';
    thumb.style.backgroundImage = `url(${m.image_url})`;
    // The image viewer (.overlay, z-index 90) sits BELOW every modal
    // (.modal-overlay, z-index 100) -- opening it while this panel is
    // still up left the photo stuck dimmed behind the panel, with only
    // the viewer's own close button escaping into view. Close this panel
    // first so the photo actually shows on top, then reopen it once the
    // viewer is closed instead of dropping all the way back to the thread.
    thumb.addEventListener('click', () => {
      $('#chat-info-modal').classList.add('hidden');
      openImageViewer(m.image_url, 'chat-info-modal');
    });
    grid.appendChild(thumb);
  });
}

function showChatInfoMainView() {
  $('#chat-info-theme-view').classList.add('hidden');
  $('#chat-info-main-view').classList.remove('hidden');
}

function openChatInfoModal() {
  if (!threadOther) return;
  closeAllPopovers();
  showChatInfoMainView();

  paintAvatar($('#chat-info-other-avatar'), threadOther);
  $('#chat-info-other-name').textContent = (threadSettings && threadSettings.nickname) || threadOther.display_name;
  $('#chat-info-other-username').textContent = `@${threadOther.username}`;
  $('#chat-info-other-link').onclick = (e) => {
    e.preventDefault();
    $('#chat-info-modal').classList.add('hidden');
    location.hash = `#/u/${threadOther.username}`;
  };

  paintAvatar($('#chat-info-me-avatar'), state.me);
  $('#chat-info-me-name').textContent = state.me.display_name;
  $('#chat-info-me-username').textContent = `@${state.me.username}`;
  $('#chat-info-me-link').onclick = (e) => {
    e.preventDefault();
    $('#chat-info-modal').classList.add('hidden');
    location.hash = `#/u/${state.me.username}`;
  };

  renderChatInfoMedia();
  updateThreadMenuLabels();
  $('#chat-info-modal').classList.remove('hidden');
}
$('#thread-author-link').addEventListener('click', (e) => {
  e.preventDefault();
  openChatInfoModal();
});
$('#chat-info-close-x').addEventListener('click', () => $('#chat-info-modal').classList.add('hidden'));
$('#chat-info-modal').addEventListener('click', (e) => {
  if (e.target.id === 'chat-info-modal') $('#chat-info-modal').classList.add('hidden');
});
// The panel's own action buttons just delegate to the "..." menu's
// existing buttons rather than duplicating their (async, API-calling)
// logic -- a real click on the full menu's equivalent item.
// stopPropagation matters here: without it, this click's original event
// keeps bubbling past the Chat info panel up to document's outside-click
// listener (it only exempts clicks inside .dropdown-menu/.picker-popover/
// etc., and a click starting on a Chat info button matches none of those),
// which calls closeAllPopovers() a second time right after the reused
// thread-menu-theme handler opens the theme picker -- shutting it again in
// the same tick, so Chat theme looked like it did nothing.
$('#chat-info-nickname').addEventListener('click', (e) => { e.stopPropagation(); $('#chat-info-modal').classList.add('hidden'); $('#thread-menu-nickname').click(); });
$('#chat-info-theme').addEventListener('click', (e) => {
  e.stopPropagation();
  updateThemeGridActive();
  $('#chat-info-main-view').classList.add('hidden');
  $('#chat-info-theme-view').classList.remove('hidden');
});
$('#chat-info-theme-back').addEventListener('click', showChatInfoMainView);
$('#chat-info-mute').addEventListener('click', (e) => { e.stopPropagation(); $('#chat-info-modal').classList.add('hidden'); $('#thread-menu-mute').click(); });

$('#thread-menu-block').addEventListener('click', async () => {
  if (!threadOther) return;
  $('#thread-menu').classList.add('hidden');
  const alreadyBlocked = $('#thread-menu-block').dataset.blocked === '1';
  const ok = await uiConfirm(
    alreadyBlocked
      ? `Unblock ${threadOther.display_name}? They'll be able to message you again.`
      : `Block ${threadOther.display_name}? They won't be able to message you, see your profile, or follow you.`,
    { title: alreadyBlocked ? 'Unblock this person?' : 'Block this person?', confirmLabel: alreadyBlocked ? 'Unblock' : 'Block', danger: !alreadyBlocked }
  );
  if (!ok) return;
  try {
    await api(`/users/${threadOther.username}/block`, { method: 'POST' });
    if (activeThreadUsername) fetchThread(activeThreadUsername, true);
  } catch (err) {
    showToast(err.message);
  }
});

// ---- Search within thread ----
$('#thread-search-btn').addEventListener('click', () => {
  const bar = $('#thread-search-bar');
  bar.classList.toggle('hidden');
  if (!bar.classList.contains('hidden')) setTimeout(() => $('#thread-search-input').focus(), 30);
  else clearThreadSearch();
});
$('#thread-search-close').addEventListener('click', () => {
  $('#thread-search-bar').classList.add('hidden');
  $('#thread-search-input').value = '';
  clearThreadSearch();
});
$('#thread-search-input').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  const rows = $$('.message-row');
  let matches = 0;
  rows.forEach((row) => {
    const text = (row.dataset.searchText || '').toLowerCase();
    const match = !q || text.includes(q);
    row.classList.toggle('search-hidden', !match);
    const bubble = row.querySelector('.message-bubble');
    if (bubble) bubble.classList.toggle('search-match', !!q && match);
    if (q && match) matches++;
  });
  $('#thread-search-count').textContent = q ? `${matches} match${matches === 1 ? '' : 'es'}` : '';
});
function clearThreadSearch() {
  $$('.message-row').forEach((row) => {
    row.classList.remove('search-hidden');
    const bubble = row.querySelector('.message-bubble');
    if (bubble) bubble.classList.remove('search-match');
  });
  $('#thread-search-count').textContent = '';
}

// ---- Pinned messages ----
function renderPinnedBar(items) {
  const bar = $('#pinned-bar');
  const pinned = items.filter((m) => m.pinned && !m.unsent);
  if (pinned.length === 0) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  bar.classList.remove('hidden');
  bar.innerHTML = '';
  pinned.forEach((m) => {
    const row = document.createElement('div');
    row.className = 'pinned-row';
    row.innerHTML = `<svg class="icon"><use href="#i-star"/></svg><span>${escapeHtml(previewOf(m))}</span>`;
    row.addEventListener('click', () => {
      const target = $(`.message-row[data-id="${m.id}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('flash');
        setTimeout(() => target.classList.remove('flash'), 900);
      }
    });
    bar.appendChild(row);
  });
}

// ---- Message rendering ----
function renderThreadMessages(items, opts = {}) {
  const el = $('#thread-messages');
  const prevScrollTop = el.scrollTop;
  el.innerHTML = '';
  if (items.length === 0) {
    el.innerHTML = emptyState('i-signal', 'Say hello — first transmission starts the thread.');
    return;
  }
  items.forEach((m) => el.appendChild(buildMessageRow(m)));

  // Only snap to the bottom when the viewer was already down there (or
  // this is the thread's first paint) — otherwise a background poll tick
  // would yank someone back down while they're reading older messages.
  el.scrollTop = opts.stickToBottom !== false ? el.scrollHeight : Math.min(prevScrollTop, el.scrollHeight);
}

function buildMessageRow(m) {
  // System messages (e.g. "X turned on disappearing messages") are a plain
  // centered pill, like Instagram's in-thread notices — no bubble, no
  // actions, no read ticks, not part of either side's "sent"/"received"
  // column.
  if (m.kind === 'system') {
    const sysRow = document.createElement('div');
    sysRow.className = 'message-row system-row';
    sysRow.dataset.id = m.id;
    const pill = document.createElement('div');
    pill.className = 'system-message-pill';
    pill.textContent = m.body || '';
    sysRow.appendChild(pill);
    return sysRow;
  }

  const row = document.createElement('div');
  const mine = m.sender_id === state.me.id;
  row.className = `message-row ${mine ? 'sent' : 'received'}`;
  row.dataset.id = m.id;
  row.dataset.searchText = [m.body, m.kind === 'sticker' ? 'sticker' : '', m.kind === 'image' ? 'photo' : ''].join(' ');

  const wrap = document.createElement('div');
  wrap.className = 'message-bubble-wrap';

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';

  if (m.unsent) {
    bubble.classList.add('unsent');
    bubble.textContent = mine ? 'You unsent a message' : 'This message was unsent';
  } else if (m.kind === 'sticker') {
    bubble.classList.add('sticker-bubble');
    bubble.textContent = m.sticker;
  } else {
    if (m.reply_to) {
      const quote = document.createElement('div');
      quote.className = 'msg-reply-quote';
      const who = m.reply_to.sender_id === state.me.id ? 'You' : ((threadOther && threadOther.display_name) || '');
      quote.innerHTML = `<b>${escapeHtml(who)}</b><br>${escapeHtml(m.reply_to.preview || '')}`;
      bubble.appendChild(quote);
    }
    if (m.kind === 'image' && m.view_once) {
      if (mine) {
        // The sender keeps seeing their own sent photo normally — it's
        // only the recipient's view that's one-time — just tagged so
        // it's clear this one disappears for the other person.
        if (m.image_url) {
          bubble.classList.add('image-bubble');
          const img = document.createElement('img');
          img.className = 'msg-image';
          img.src = m.image_url;
          img.addEventListener('click', () => openImageViewer(m.image_url));
          bubble.appendChild(img);
        }
        const tag = document.createElement('div');
        tag.className = 'view-once-tag';
        tag.innerHTML = `<svg class="icon icon-xs"><use href="#i-eye-off"/></svg>${m.view_once_opened ? 'Opened' : 'View once'}`;
        bubble.appendChild(tag);
      } else if (m.view_once_opened) {
        const vo = document.createElement('div');
        vo.className = 'view-once-bubble opened';
        vo.innerHTML = `<svg class="icon icon-xs"><use href="#i-eye-off"/></svg><span>Opened</span>`;
        bubble.appendChild(vo);
      } else {
        const vo = document.createElement('button');
        vo.type = 'button';
        vo.className = 'view-once-bubble';
        vo.innerHTML = `<svg class="icon icon-xs"><use href="#i-eye-off"/></svg><span>Photo · Tap to view once</span>`;
        vo.addEventListener('click', () => openViewOncePhoto(m.id));
        bubble.appendChild(vo);
      }
      if (m.body) {
        const cap = document.createElement('div');
        cap.className = 'msg-caption';
        cap.innerHTML = linkifyMentions(m.body);
        bubble.appendChild(cap);
      }
    } else if (m.kind === 'image' && m.image_url) {
      bubble.classList.add('image-bubble');
      const img = document.createElement('img');
      img.className = 'msg-image';
      img.src = m.image_url;
      img.addEventListener('click', () => openImageViewer(m.image_url));
      bubble.appendChild(img);
      if (m.body) {
        const cap = document.createElement('div');
        cap.className = 'msg-caption';
        cap.innerHTML = linkifyMentions(m.body);
        bubble.appendChild(cap);
      }
    } else if (m.kind === 'gif' && m.image_url) {
      bubble.classList.add('image-bubble', 'gif-bubble');
      const img = document.createElement('img');
      img.className = 'msg-image';
      img.src = m.image_url;
      img.addEventListener('click', () => openImageViewer(m.image_url));
      bubble.appendChild(img);
      if (m.body) {
        const cap = document.createElement('div');
        cap.className = 'msg-caption';
        cap.innerHTML = linkifyMentions(m.body);
        bubble.appendChild(cap);
      }
    } else if (m.kind === 'document' && m.document_url) {
      bubble.classList.add('doc-bubble');
      const link = document.createElement('a');
      link.className = 'msg-document';
      link.href = /^(https?:\/\/|\/uploads\/)/i.test(m.document_url || '') ? m.document_url : '#';
      link.target = '_blank';
      link.rel = 'noopener';
      link.innerHTML = `
        <span class="msg-document-icon"><svg class="icon"><use href="#i-image"/></svg></span>
        <span class="msg-document-info">
          <span class="msg-document-name">${escapeHtml(m.document_name || 'File')}</span>
          <span class="msg-document-size">${formatFileSize(m.document_size)}</span>
        </span>
      `;
      bubble.appendChild(link);
    } else if (m.kind === 'contact' && m.contact_username) {
      bubble.classList.add('contact-bubble');
      const card = document.createElement('a');
      card.className = 'msg-contact';
      card.href = `#/u/${m.contact_username}`;
      card.innerHTML = `
        <span class="avatar msg-contact-avatar"></span>
        <span class="msg-contact-info">
          <span class="msg-contact-name">@${escapeHtml(m.contact_username)}</span>
          <span class="msg-contact-sub">View profile</span>
        </span>
      `;
      bubble.appendChild(card);
      api(`/users/${m.contact_username}`).then((u) => paintAvatar(card.querySelector('.msg-contact-avatar'), u)).catch(() => {});
    } else if (m.body) {
      const textNode = document.createElement('div');
      textNode.innerHTML = linkifyMentions(m.body);
      bubble.appendChild(textNode);
    }
    bubble.addEventListener('dblclick', () => toggleReaction(m.id, '❤️'));
  }

  const actionsBtn = document.createElement('button');
  actionsBtn.type = 'button';
  actionsBtn.className = 'msg-actions-btn';
  actionsBtn.textContent = '⋯';
  actionsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const existing = row.querySelector('.msg-action-panel');
    if (existing) { existing.remove(); return; }
    closeAllPopovers();
    const panel = buildActionPanel(m, mine);
    row.appendChild(panel);
    // Instagram flips the menu to open upward when there isn't room below
    // it — without this it was opening downward near the bottom of the
    // thread and getting clipped/hidden by the composer bar.
    requestAnimationFrame(() => {
      const threadEl = $('#thread-messages');
      const threadRect = threadEl.getBoundingClientRect();
      let panelRect = panel.getBoundingClientRect();
      if (panelRect.bottom > threadRect.bottom) panel.classList.add('flip-up');
      // Flipping up to dodge the composer bar can, for a message near the
      // very top of the scrolled thread, push the panel's top edge past
      // the thread container's own overflow boundary -- getting its top
      // rows clipped clean off instead of just repositioned. Re-measure
      // after any flip and nudge the panel back inside either edge.
      panelRect = panel.getBoundingClientRect();
      if (panelRect.top < threadRect.top) {
        panel.style.transform = `translateY(${threadRect.top - panelRect.top}px)`;
      } else if (panelRect.bottom > threadRect.bottom) {
        panel.style.transform = `translateY(${threadRect.bottom - panelRect.bottom}px)`;
      }
    });
  });

  if (!m.unsent && m.story_ref_id) {
    const tag = document.createElement('div');
    tag.className = 'story-ref-tag';
    const label = m.kind === 'sticker'
      ? (mine ? 'You reacted to a story' : 'Reacted to your story')
      : (mine ? 'You replied to a story' : 'Replied to your story');
    tag.innerHTML = `${m.story_ref_thumb ? `<img class="story-ref-thumb" src="${m.story_ref_thumb}" alt="" />` : ''}<span>${label}</span>`;
    tag.addEventListener('click', () => openStoryRefFromMessage(m));
    wrap.appendChild(tag);
  }
  if (!m.unsent) wrap.appendChild(actionsBtn);
  wrap.appendChild(bubble);
  row.appendChild(wrap);

  if (!m.unsent && m.reactions && m.reactions.length > 0) {
    const reactRow = document.createElement('div');
    reactRow.className = 'msg-reactions-row';
    m.reactions.forEach((r) => {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `msg-reaction-pill${r.user_ids.includes(state.me.id) ? ' mine' : ''}`;
      pill.innerHTML = `${escapeHtml(r.emoji)}${r.count > 1 ? `<span class="msg-reaction-count">${r.count}</span>` : ''}`;
      pill.addEventListener('click', () => toggleReaction(m.id, r.emoji));
      reactRow.appendChild(pill);
    });
    row.appendChild(reactRow);
  }

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = (m.pinned ? '📌 ' : '') + `${timeAgo(m.created_at)} ago`;
  if (m.edited) {
    const editedSpan = document.createElement('span');
    editedSpan.className = 'msg-edited';
    editedSpan.textContent = ' · edited';
    meta.appendChild(editedSpan);
  }
  // Read receipts on every message you sent, not just the last one — one
  // tick once it's reached the other person (delivered but not opened
  // yet), two ticks — and a color change — once they've actually seen it.
  if (mine && !m.unsent) {
    const status = document.createElement('span');
    status.className = `msg-status${m.read ? ' seen' : ''}`;
    status.title = m.read ? 'Seen' : 'Delivered';
    status.innerHTML = m.read
      ? '<svg class="icon icon-xs"><use href="#i-tick-two"/></svg>'
      : '<svg class="icon icon-xs"><use href="#i-tick-one"/></svg>';
    meta.appendChild(status);
  }
  row.appendChild(meta);

  return row;
}

// Reveals a view-once photo exactly once: hits the dedicated open
// endpoint (the only place the real image_url is ever handed to the
// recipient), pops it into the full-screen viewer, then swaps the bubble
// to its permanent "Opened" state without a full thread refetch.
async function openViewOncePhoto(messageId) {
  const item = state.threadItems.find((x) => x.id === messageId);
  if (!item) return;
  try {
    const res = await api(`/messages/${messageId}/view-once/open`, { method: 'POST' });
    item.view_once_opened = true;
    item.image_url = null;
    const row = document.querySelector(`.message-row[data-id="${messageId}"]`);
    if (row) row.replaceWith(buildMessageRow(item));
    openImageViewer(res.image_url);
  } catch (err) {
    showToast(err.message);
    item.view_once_opened = true;
    const row = document.querySelector(`.message-row[data-id="${messageId}"]`);
    if (row) row.replaceWith(buildMessageRow(item));
  }
}

function buildActionPanel(m, mine) {
  const panel = document.createElement('div');
  panel.className = 'msg-action-panel';

  if (!m.unsent) {
    const quick = document.createElement('div');
    quick.className = 'msg-quick-reactions';
    QUICK_REACTIONS.forEach((emoji) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = emoji;
      btn.addEventListener('click', () => { toggleReaction(m.id, emoji); closeAllPopovers(); });
      quick.appendChild(btn);
    });
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.title = 'More emoji';
    moreBtn.textContent = '+';
    moreBtn.addEventListener('click', () => { closeAllPopovers(); openReactionEmojiPicker(m.id); });
    quick.appendChild(moreBtn);
    panel.appendChild(quick);
  }

  const addItem = (label, handler, danger) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `msg-action-item${danger ? ' danger' : ''}`;
    btn.textContent = label;
    btn.addEventListener('click', () => { handler(); closeAllPopovers(); });
    panel.appendChild(btn);
  };

  if (!m.unsent) {
    addItem('Reply', () => startReply(m));
    if (m.kind === 'text') addItem('Copy', () => { if (navigator.clipboard) navigator.clipboard.writeText(m.body || ''); });
    addItem(m.pinned ? 'Unpin' : 'Pin', () => togglePin(m.id));
    if (mine && m.kind === 'text') addItem('Edit', () => startEdit(m));
    if (mine) addItem('Info', () => showMessageInfo(m));
    addItem('Delete for me', () => deleteMessage(m.id, 'me'));
    if (mine) addItem('Unsend for everyone', () => deleteMessage(m.id, 'everyone'), true);
  }

  return panel;
}

// "Info" on your own message — who's seen it and when, since it's the
// deeper alternative to reading tick colors: a real timestamp for sent,
// delivered, and seen (a 1:1 DM, so "who" is always just the one other
// person in the thread). Reuses the same confirm dialog as everywhere else
// in the app (with a plain-text, line-broken body) rather than a bespoke
// modal, so it stays visually consistent for a one-off read-only panel.
function showMessageInfo(m) {
  const otherName = (threadOther && threadOther.display_name) || 'them';
  const lines = [
    `Sent: ${new Date(m.created_at).toLocaleString()}`,
    `Delivered to: ${otherName}`,
    `Seen: ${m.read ? otherName + (m.read_at ? ' · ' + new Date(m.read_at).toLocaleString() : '') : 'Not yet'}`,
  ];
  uiConfirm(lines.join('\n'), { title: 'Message info', confirmLabel: 'Close', hideCancel: true });
}

async function toggleReaction(messageId, emoji) {
  try {
    await api(`/messages/${messageId}/react`, { method: 'POST', body: JSON.stringify({ emoji }) });
    if (activeThreadUsername) fetchThread(activeThreadUsername, false);
  } catch (err) {
    showToast(err.message);
  }
}

async function togglePin(messageId) {
  try {
    await api(`/messages/${messageId}/pin`, { method: 'POST' });
    if (activeThreadUsername) fetchThread(activeThreadUsername, false);
  } catch (err) {
    showToast(err.message);
  }
}

async function deleteMessage(messageId, scope) {
  const confirmMsg = scope === 'everyone' ? "Unsend this message for everyone? This can't be undone." : 'Delete this message for you?';
  if (!(await uiConfirm(confirmMsg, { title: 'Unsend / delete?', confirmLabel: scope === 'everyone' ? 'Unsend' : 'Delete', danger: true }))) return;
  try {
    await api(`/messages/${messageId}?scope=${scope}`, { method: 'DELETE' });
    if (activeThreadUsername) fetchThread(activeThreadUsername, true);
  } catch (err) {
    showToast(err.message);
  }
}

function startReply(m) {
  state.replyTarget = m;
  state.editTarget = null;
  $('#edit-banner').classList.add('hidden');
  $('#reply-preview-bar').classList.remove('hidden');
  $('#reply-preview-text').textContent = previewOf(m);
  $('#thread-input').focus();
}
function cancelReply() {
  state.replyTarget = null;
  $('#reply-preview-bar').classList.add('hidden');
}
function startEdit(m) {
  state.editTarget = m;
  state.replyTarget = null;
  $('#reply-preview-bar').classList.add('hidden');
  $('#edit-banner').classList.remove('hidden');
  $('#thread-input').value = m.body || '';
  $('#thread-input').focus();
}
function cancelEdit() {
  state.editTarget = null;
  $('#edit-banner').classList.add('hidden');
  $('#thread-input').value = '';
}
$('#reply-preview-cancel').addEventListener('click', cancelReply);
$('#edit-banner-cancel').addEventListener('click', cancelEdit);

$('#thread-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#thread-input');
  const body = input.value.trim();
  if (!body || !activeThreadUsername) return;
  const editing = state.editTarget;
  try {
    if (editing) {
      await api(`/messages/${editing.id}`, { method: 'PATCH', body: JSON.stringify({ body }) });
      cancelEdit();
    } else {
      const payload = { body, kind: 'text' };
      if (state.replyTarget) { payload.reply_to_id = state.replyTarget.id; cancelReply(); }
      await api(`/messages/with/${activeThreadUsername}`, { method: 'POST', body: JSON.stringify(payload) });
    }
    input.value = '';
    fetchThread(activeThreadUsername, true);
  } catch (err) {
    showToast(err.message);
  }
});

// Sending a photo as "view once" is a per-photo choice: tap the eye-off
// button to arm it, pick a photo, and it resets automatically after that
// one send so it's never accidentally left on for a later photo.
let sendNextImageAsViewOnce = false;

$('#thread-viewonce-btn').addEventListener('click', () => {
  sendNextImageAsViewOnce = !sendNextImageAsViewOnce;
  $('#thread-viewonce-btn').classList.toggle('active', sendNextImageAsViewOnce);
  $('#thread-viewonce-btn').title = sendNextImageAsViewOnce
    ? 'View once armed — next photo disappears after it’s opened'
    : 'Send next photo as view once';
});

$('#thread-image-input').addEventListener('change', async (e) => {
  let file = e.target.files[0];
  if (!file || !activeThreadUsername) { e.target.value = ''; return; }
  const viewOnce = sendNextImageAsViewOnce;
  try {
    file = await openCropModal(file);
    const url = await uploadFile(file);
    const caption = $('#thread-input').value.trim();
    const payload = { kind: 'image', image_url: url };
    if (viewOnce) payload.view_once = true;
    if (caption) payload.body = caption;
    if (state.replyTarget) { payload.reply_to_id = state.replyTarget.id; cancelReply(); }
    await api(`/messages/with/${activeThreadUsername}`, { method: 'POST', body: JSON.stringify(payload) });
    $('#thread-input').value = '';
    fetchThread(activeThreadUsername, true);
  } catch (err) {
    showToast(err.message);
  } finally {
    e.target.value = '';
    if (viewOnce) {
      sendNextImageAsViewOnce = false;
      $('#thread-viewonce-btn').classList.remove('active');
      $('#thread-viewonce-btn').title = 'Send next photo as view once';
    }
  }
});

// ---- Documents ----
async function uploadDocument(file) {
  const form = new FormData();
  form.append('file', file);
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch('/api/uploads/document', { method: 'POST', headers, body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'upload failed');
  return data;
}

$('#thread-document-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || !activeThreadUsername) { e.target.value = ''; return; }
  try {
    const { url, name, size } = await uploadDocument(file);
    const payload = { kind: 'document', document_url: url, document_name: name, document_size: size };
    if (state.replyTarget) { payload.reply_to_id = state.replyTarget.id; cancelReply(); }
    await api(`/messages/with/${activeThreadUsername}`, { method: 'POST', body: JSON.stringify(payload) });
    fetchThread(activeThreadUsername, true);
  } catch (err) {
    showToast(err.message);
  } finally {
    e.target.value = '';
  }
});

// ---- Share a contact ----
$('#thread-contact-btn').addEventListener('click', () => openContactPicker());
$('#contact-picker-close-x').addEventListener('click', () => $('#contact-picker-overlay').classList.add('hidden'));
$('#contact-picker-overlay').addEventListener('click', (e) => {
  if (e.target.id === 'contact-picker-overlay') $('#contact-picker-overlay').classList.add('hidden');
});

let contactPickerDebounce = null;
function openContactPicker() {
  $('#contact-picker-overlay').classList.remove('hidden');
  $('#contact-picker-search').value = '';
  renderContactPickerResults([]);
  $('#contact-picker-search').focus();
}
async function renderContactPickerResults(items) {
  const list = $('#contact-picker-list');
  list.innerHTML = '';
  if (items.length === 0) {
    list.innerHTML = emptyState('i-user', 'Search for someone to share their profile.');
    return;
  }
  items.forEach((u) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'people-row';
    row.innerHTML = `<span class="avatar avatar-sm"></span><span class="people-row-info"><b></b><span class="handle"></span></span>`;
    paintAvatar(row.querySelector('.avatar'), u);
    row.querySelector('b').textContent = u.display_name;
    row.querySelector('.handle').textContent = `@${u.username}`;
    row.addEventListener('click', () => sendContactCard(u.username));
    list.appendChild(row);
  });
}
async function sendContactCard(username) {
  if (!activeThreadUsername) return;
  try {
    const payload = { kind: 'contact', contact_username: username };
    await api(`/messages/with/${activeThreadUsername}`, { method: 'POST', body: JSON.stringify(payload) });
    $('#contact-picker-overlay').classList.add('hidden');
    fetchThread(activeThreadUsername, true);
  } catch (err) {
    showToast(err.message);
  }
}
$('#contact-picker-search').addEventListener('input', (e) => {
  clearTimeout(contactPickerDebounce);
  const q = e.target.value.trim();
  if (!q) { renderContactPickerResults([]); return; }
  contactPickerDebounce = setTimeout(async () => {
    try {
      const data = await api(`/users/search?q=${encodeURIComponent(q)}`);
      renderContactPickerResults(data.items);
    } catch (err) {
      // non-critical
    }
  }, 250);
});

// ---- Sticker picker ----
function buildStickerGrid() {
  const grid = $('#sticker-grid');
  grid.innerHTML = '';
  STICKERS.forEach((s) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = s;
    btn.addEventListener('click', async () => {
      closeAllPopovers();
      if (!activeThreadUsername) return;
      try {
        const payload = { kind: 'sticker', sticker: s };
        if (state.replyTarget) { payload.reply_to_id = state.replyTarget.id; cancelReply(); }
        await api(`/messages/with/${activeThreadUsername}`, { method: 'POST', body: JSON.stringify(payload) });
        fetchThread(activeThreadUsername, true);
      } catch (err) {
        showToast(err.message);
      }
    });
    grid.appendChild(btn);
  });
}
buildStickerGrid();
$('#thread-tools-toggle').addEventListener('click', (e) => {
  e.stopPropagation();
  const wasOpen = $('#thread-tools-extra').classList.contains('open');
  closeAllPopovers();
  if (!wasOpen) {
    $('#thread-tools-extra').classList.add('open');
    $('#thread-tools-toggle').classList.add('open');
  }
});
$('#thread-sticker-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const picker = $('#sticker-picker');
  const opening = picker.classList.contains('hidden');
  closeAllPopovers();
  if (opening) picker.classList.remove('hidden');
});
$('#thread-gif-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  toggleGenericGifPicker($('#thread-gif-btn'), async (gif) => {
    closeGenericGifPicker();
    if (!activeThreadUsername) return;
    try {
      const payload = { kind: 'gif', gif_url: gif.url };
      if (state.replyTarget) { payload.reply_to_id = state.replyTarget.id; cancelReply(); }
      await api(`/messages/with/${activeThreadUsername}`, { method: 'POST', body: JSON.stringify(payload) });
      fetchThread(activeThreadUsername, true);
    } catch (err) {
      showToast(err.message);
    }
  });
});

// ---- Chat theme picker ----
// Shared between the compose-bar popover (#theme-grid) and the Chat info
// panel's "Chat theme" sub-view (#chat-info-theme-grid) -- same option
// list and swatches, just wired to a different post-pick callback.
function populateThemeGrid(grid, onPick) {
  grid.innerHTML = '';
  const options = [{ id: '', label: 'Default', swatch: 'linear-gradient(135deg, #7c5cff, #9c7bff)' }, ...CHAT_THEMES];
  options.forEach((t) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'theme-option';
    btn.dataset.theme = t.id;
    const swatch = document.createElement('span');
    swatch.className = 'theme-swatch';
    swatch.style.background = t.swatch;
    const label = document.createElement('span');
    label.className = 'theme-label';
    label.textContent = t.label;
    btn.appendChild(swatch);
    btn.appendChild(label);
    btn.addEventListener('click', () => onPick(t.id));
    grid.appendChild(btn);
  });
}
populateThemeGrid($('#theme-grid'), (themeId) => applyTheme(themeId));
populateThemeGrid($('#chat-info-theme-grid'), async (themeId) => {
  await applyTheme(themeId);
  // Applied from inside Chat info -- go back to the main view and close
  // the whole panel, rather than leaving the sub-view open on its own.
  showChatInfoMainView();
  $('#chat-info-modal').classList.add('hidden');
});

function updateThemeGridActive() {
  const current = (threadSettings && threadSettings.theme) || '';
  $$('#theme-grid .theme-option, #chat-info-theme-grid .theme-option').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.theme || '') === current);
  });
}

async function applyTheme(themeId) {
  if (!threadOther) return;
  try {
    threadSettings = await patchConvSettings(threadOther.username, { theme: themeId || null });
    $('#thread-active').dataset.theme = threadSettings.theme || '';
    closeAllPopovers();
    loadConversations();
    // Theme is shared, so the server drops a real in-thread system message
    // both people see (not just you) — refetch so it shows up right away
    // instead of a toast, same as the disappearing-messages toggle.
    fetchThread(threadOther.username, false);
  } catch (err) {
    showToast(err.message);
  }
}

// ---- Emoji picker (compose + react) ----
function buildEmojiGrid() {
  const grid = $('#emoji-grid');
  grid.innerHTML = '';
  EMOJI_LIST.forEach((em) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = em;
    btn.dataset.kw = EMOJI_KEYWORDS[em] || '';
    btn.addEventListener('click', () => handleEmojiPick(em));
    grid.appendChild(btn);
  });
}
buildEmojiGrid();

$('#emoji-search-input').addEventListener('input', () => {
  const query = $('#emoji-search-input').value;
  const searching = query.trim().length > 0;
  const visible = filterEmojiGrid($('#emoji-grid'), query);
  $('#emoji-empty-msg').classList.toggle('hidden', visible !== 0);
  // Recently-used only makes sense as a browsing shortcut, not while
  // actively searching, so it steps aside until the query is cleared.
  $('#emoji-recent-grid').classList.toggle('hidden', searching);
  $('#emoji-recent-label').classList.toggle('hidden', searching || recentEmoji().length === 0);
  $('#emoji-all-label').textContent = searching ? 'Results' : 'Emoji';
});
$('#emoji-search-input').addEventListener('click', (e) => e.stopPropagation());
function resetEmojiSearch() {
  const input = $('#emoji-search-input');
  input.value = '';
  filterEmojiGrid($('#emoji-grid'), '');
  $('#emoji-empty-msg').classList.add('hidden');
  $('#emoji-recent-grid').classList.remove('hidden');
  $('#emoji-recent-label').classList.toggle('hidden', recentEmoji().length === 0);
  $('#emoji-all-label').textContent = 'Emoji';
}

function recentEmoji() {
  try { return JSON.parse(localStorage.getItem('pulse_recent_emoji') || '[]'); } catch (e) { return []; }
}
function pushRecentEmoji(em) {
  let recent = recentEmoji().filter((e) => e !== em);
  recent.unshift(em);
  recent = recent.slice(0, 16);
  try { localStorage.setItem('pulse_recent_emoji', JSON.stringify(recent)); } catch (e) { /* ignore */ }
  renderRecentEmoji();
}
function renderRecentEmoji() {
  const recent = recentEmoji();
  $('#emoji-recent-label').classList.toggle('hidden', recent.length === 0);
  const grid = $('#emoji-recent-grid');
  grid.innerHTML = '';
  recent.forEach((em) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = em;
    btn.addEventListener('click', () => handleEmojiPick(em));
    grid.appendChild(btn);
  });
}
renderRecentEmoji();

function handleEmojiPick(em) {
  pushRecentEmoji(em);
  if (emojiPickerMode.mode === 'react' && emojiPickerMode.messageId) {
    // Reacting is a single, immediate action — close right away, same as
    // tapping a sticker.
    toggleReaction(emojiPickerMode.messageId, em);
    closeAllPopovers();
  } else {
    // Composing a message: stay open so several emoji can be dropped in
    // one after another. It only closes when you click outside it.
    const input = $('#thread-input');
    input.value += em;
    input.focus();
  }
}
function openReactionEmojiPicker(messageId) {
  emojiPickerMode = { mode: 'react', messageId };
  resetEmojiSearch();
  $('#emoji-picker').classList.remove('hidden');
  setTimeout(() => $('#emoji-search-input').focus(), 30);
}
$('#thread-emoji-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  emojiPickerMode = { mode: 'compose', messageId: null };
  const picker = $('#emoji-picker');
  const opening = picker.classList.contains('hidden');
  closeAllPopovers();
  if (opening) {
    resetEmojiSearch();
    picker.classList.remove('hidden');
    setTimeout(() => $('#emoji-search-input').focus(), 30);
  }
});

// ---- Generic emoji popover (bio field, post composer, comments) ----
// A small standalone picker independent of the thread's #emoji-picker
// (which is pinned to the messaging layout) — positioned next to
// whichever trigger button opened it, and it inserts into whatever
// target input/textarea that trigger was wired to.
let genericEmojiPopoverEl = null;
// Filters a grid of emoji buttons (each carrying its searchable keywords in
// data-kw, space/underscore separated) against a query. Matches if any
// individual keyword TOKEN starts with the query, or the query exactly
// matches the emoji glyph itself. Token-prefix rather than a raw substring
// match on the whole keyword string — otherwise "cat" would match the
// woozy face (its keywords include "intoxicated") before it matches an
// actual cat, since mid-word hits aren't what anyone means by a search.
// Shared by every emoji picker in the app so search behaves identically
// everywhere.
function filterEmojiGrid(grid, query) {
  const q = query.trim().toLowerCase();
  let visible = 0;
  grid.querySelectorAll('button').forEach((btn) => {
    let match = !q || btn.textContent === q;
    if (!match) match = btn.dataset.kw.split(/[\s_]+/).some((token) => token.startsWith(q));
    btn.classList.toggle('hidden', !match);
    if (match) visible++;
  });
  grid.classList.toggle('emoji-grid-empty', visible === 0);
  return visible;
}
function ensureGenericEmojiPopover() {
  if (genericEmojiPopoverEl) return genericEmojiPopoverEl;
  const el = document.createElement('div');
  el.className = 'picker-popover generic-emoji-popover hidden';
  el.style.position = 'fixed';
  const searchWrap = document.createElement('div');
  searchWrap.className = 'emoji-search-wrap';
  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.placeholder = 'Search emoji…';
  searchInput.className = 'emoji-search-input';
  searchInput.addEventListener('click', (e) => e.stopPropagation());
  searchWrap.appendChild(searchInput);
  el.appendChild(searchWrap);
  const emptyMsg = document.createElement('div');
  emptyMsg.className = 'emoji-empty-msg hidden';
  emptyMsg.textContent = 'No emoji found';
  el.appendChild(emptyMsg);
  const grid = document.createElement('div');
  grid.className = 'picker-grid';
  EMOJI_LIST.forEach((em) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = em;
    btn.dataset.kw = EMOJI_KEYWORDS[em] || '';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (genericEmojiPopoverEl._onPick) genericEmojiPopoverEl._onPick(em);
    });
    grid.appendChild(btn);
  });
  el.appendChild(grid);
  document.body.appendChild(el);
  searchInput.addEventListener('input', () => {
    const visible = filterEmojiGrid(grid, searchInput.value);
    emptyMsg.classList.toggle('hidden', visible !== 0);
  });
  genericEmojiPopoverEl = el;
  genericEmojiPopoverEl._searchInput = searchInput;
  genericEmojiPopoverEl._grid = grid;
  return el;
}
function closeGenericEmojiPicker() {
  if (genericEmojiPopoverEl) genericEmojiPopoverEl.classList.add('hidden');
}
function toggleGenericEmojiPicker(triggerBtn, onPick) {
  const el = ensureGenericEmojiPopover();
  const alreadyOpenForThis = !el.classList.contains('hidden') && el._trigger === triggerBtn;
  closeAllPopovers();
  closeGenericEmojiPicker();
  if (alreadyOpenForThis) return;
  const rect = triggerBtn.getBoundingClientRect();
  const width = 300;
  el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  el.style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 280)}px`;
  el._onPick = onPick;
  el._trigger = triggerBtn;
  el._searchInput.value = '';
  filterEmojiGrid(el._grid, '');
  el.querySelector('.emoji-empty-msg').classList.add('hidden');
  el.classList.remove('hidden');
  setTimeout(() => el._searchInput.focus(), 30);
}
// Inserts at the end of the field's current value — same simple approach
// the thread composer's emoji picker already uses.
function attachEmojiButton(triggerBtn, targetEl) {
  triggerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleGenericEmojiPicker(triggerBtn, (em) => {
      targetEl.value += em;
      targetEl.dispatchEvent(new Event('input', { bubbles: true }));
      targetEl.focus();
    });
  });
}
document.addEventListener('click', (e) => {
  if (!genericEmojiPopoverEl || genericEmojiPopoverEl.classList.contains('hidden')) return;
  if (e.target.closest('.generic-emoji-popover')) return;
  if (genericEmojiPopoverEl._trigger && genericEmojiPopoverEl._trigger.contains(e.target)) return;
  closeGenericEmojiPicker();
});

attachEmojiButton($('#compose-emoji-btn'), $('#compose-body'));
attachEmojiButton($('#bio-emoji-btn'), $('#edit-bio'));
attachEmojiButton($('#ui-modal-emoji-btn'), $('#ui-modal-input'));

// ---- Generic GIF popover (thread compose bar, post composer, comments) ----
// Same shape as the generic emoji popover above: one shared element,
// repositioned/repurposed per trigger button via an _onPick callback.
// Unlike the emoji grid (a static in-memory list), this fetches thumbnails
// from the GIPHY proxy (src/routes/gifs.js), so it shows a loading/empty/
// "not configured" state instead of filtering instantly.
let genericGifPopoverEl = null;
let gifSearchDebounceTimer = null;

async function fetchGifs(query) {
  const q = (query || '').trim();
  const path = q ? `/gifs/search?q=${encodeURIComponent(q)}` : '/gifs/trending';
  return api(path);
}

function renderGifGrid(grid, gifs) {
  grid.innerHTML = '';
  gifs.forEach((g) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gif-grid-item';
    const img = document.createElement('img');
    img.src = g.preview_url;
    img.alt = g.title || 'GIF';
    img.loading = 'lazy';
    btn.appendChild(img);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (genericGifPopoverEl._onPick) genericGifPopoverEl._onPick(g);
    });
    grid.appendChild(btn);
  });
}

function ensureGenericGifPopover() {
  if (genericGifPopoverEl) return genericGifPopoverEl;
  const el = document.createElement('div');
  el.className = 'picker-popover generic-gif-popover hidden';
  el.style.position = 'fixed';

  const searchWrap = document.createElement('div');
  searchWrap.className = 'emoji-search-wrap';
  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.placeholder = 'Search GIFs…';
  searchInput.className = 'emoji-search-input';
  searchInput.addEventListener('click', (e) => e.stopPropagation());
  searchWrap.appendChild(searchInput);
  el.appendChild(searchWrap);

  const emptyMsg = document.createElement('div');
  emptyMsg.className = 'emoji-empty-msg hidden';
  emptyMsg.textContent = 'No GIFs found';
  el.appendChild(emptyMsg);

  const notConfiguredMsg = document.createElement('div');
  notConfiguredMsg.className = 'emoji-empty-msg hidden';
  notConfiguredMsg.textContent = "GIFs aren't set up yet";
  el.appendChild(notConfiguredMsg);

  const grid = document.createElement('div');
  grid.className = 'picker-grid gif-grid';
  el.appendChild(grid);
  document.body.appendChild(el);

  let requestId = 0;
  async function runSearch(q) {
    const thisRequest = ++requestId;
    try {
      const data = await fetchGifs(q);
      if (thisRequest !== requestId) return; // a newer search superseded this one
      if (!data.configured) {
        grid.innerHTML = '';
        notConfiguredMsg.classList.remove('hidden');
        emptyMsg.classList.add('hidden');
        return;
      }
      notConfiguredMsg.classList.add('hidden');
      emptyMsg.textContent = 'No GIFs found';
      renderGifGrid(grid, data.items || []);
      emptyMsg.classList.toggle('hidden', (data.items || []).length !== 0);
    } catch (err) {
      if (thisRequest !== requestId) return;
      grid.innerHTML = '';
      notConfiguredMsg.classList.add('hidden');
      emptyMsg.textContent = 'Could not load GIFs';
      emptyMsg.classList.remove('hidden');
    }
  }
  searchInput.addEventListener('input', () => {
    clearTimeout(gifSearchDebounceTimer);
    gifSearchDebounceTimer = setTimeout(() => runSearch(searchInput.value), 300);
  });

  genericGifPopoverEl = el;
  genericGifPopoverEl._searchInput = searchInput;
  genericGifPopoverEl._grid = grid;
  genericGifPopoverEl._runSearch = runSearch;
  return el;
}
function closeGenericGifPicker() {
  if (genericGifPopoverEl) genericGifPopoverEl.classList.add('hidden');
}
function toggleGenericGifPicker(triggerBtn, onPick) {
  const el = ensureGenericGifPopover();
  const alreadyOpenForThis = !el.classList.contains('hidden') && el._trigger === triggerBtn;
  closeAllPopovers();
  closeGenericGifPicker();
  if (alreadyOpenForThis) return;
  const rect = triggerBtn.getBoundingClientRect();
  const width = 300;
  el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  el.style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 320)}px`;
  el._onPick = onPick;
  el._trigger = triggerBtn;
  el._searchInput.value = '';
  el.classList.remove('hidden');
  el._runSearch('');
  setTimeout(() => el._searchInput.focus(), 30);
}
document.addEventListener('click', (e) => {
  if (!genericGifPopoverEl || genericGifPopoverEl.classList.contains('hidden')) return;
  if (e.target.closest('.generic-gif-popover')) return;
  if (genericGifPopoverEl._trigger && genericGifPopoverEl._trigger.contains(e.target)) return;
  closeGenericGifPicker();
});

// ---- Full-screen image viewer ----
// `returnModalId`: when the viewer was opened from on top of another modal
// (e.g. Chat info's shared-media grid), that modal's id is remembered here
// and reopened once the viewer closes, instead of leaving the user dropped
// all the way back out to the thread behind it.
let imageViewerReturnModalId = null;
function openImageViewer(url, returnModalId) {
  imageViewerReturnModalId = returnModalId || null;
  $('#image-viewer-img').src = url;
  $('#image-viewer-overlay').classList.remove('hidden');
}
function closeImageViewer() {
  $('#image-viewer-overlay').classList.add('hidden');
  if (imageViewerReturnModalId) {
    $(`#${imageViewerReturnModalId}`).classList.remove('hidden');
    imageViewerReturnModalId = null;
  }
}
$('#image-viewer-close').addEventListener('click', closeImageViewer);
$('#image-viewer-overlay').addEventListener('click', (e) => {
  if (e.target.id === 'image-viewer-overlay') closeImageViewer();
});

// ---- Typing indicator + presence ----
$('#thread-input').addEventListener('input', () => {
  if (!activeThreadUsername || !threadOther) return;
  const now = Date.now();
  if (now - typingSendThrottle > 2000) {
    typingSendThrottle = now;
    if (socket && socket.connected) socket.emit('typing', { otherId: threadOther.id });
  }
});

// No polling here at all -- the 'typing' socket listener (see
// connectSocket() below) shows the indicator the instant a ping arrives
// and this timeout just hides it again if pings stop coming (the other
// person stopped typing, or navigated away).
let typingHideTimeout = null;
function startTypingWatch(username) {
  stopTypingPoll();
}
function noteTypingPing() {
  $('#typing-indicator').classList.remove('hidden');
  $('#thread-messages').scrollTop = $('#thread-messages').scrollHeight;
  clearTimeout(typingHideTimeout);
  typingHideTimeout = setTimeout(() => $('#typing-indicator').classList.add('hidden'), 3000);
}
function stopTypingPoll() {
  if (typingPollInterval) { clearInterval(typingPollInterval); typingPollInterval = null; }
  clearTimeout(typingHideTimeout);
  $('#typing-indicator').classList.add('hidden');
}

// ---- Ambient starfield ----
function initStarfield() {
  const canvas = $('#starfield');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let stars = [];

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const count = Math.round((canvas.width * canvas.height) / 9000);
    stars = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: Math.random() * 1.3 + 0.3,
      baseAlpha: Math.random() * 0.6 + 0.25,
      speed: Math.random() * 0.015 + 0.005,
      phase: Math.random() * Math.PI * 2,
    }));
  }

  function frame(t) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of stars) {
      const twinkle = Math.sin(t * s.speed + s.phase) * 0.35;
      ctx.globalAlpha = Math.max(0, Math.min(1, s.baseAlpha + twinkle));
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(frame);
  }

  window.addEventListener('resize', resize);
  resize();
  requestAnimationFrame(frame);
}

function initShootingStars() {
  const container = $('#shooting-stars');
  if (!container) return;
  function spawn() {
    const star = document.createElement('div');
    star.className = 'shooting-star';
    star.style.top = `${Math.random() * 50}%`;
    star.style.left = `${50 + Math.random() * 45}%`;
    container.appendChild(star);
    setTimeout(() => star.remove(), 1700);
  }
  function loop() {
    spawn();
    setTimeout(loop, 5000 + Math.random() * 7000);
  }
  setTimeout(loop, 2000);
}

initStarfield();
initShootingStars();
initColorMode();
attachMentionAutocomplete($('#compose-body'));
attachMentionAutocomplete($('#thread-input'));

// ---- Settings ----
// Set from loadSettings() and read by the password form and the delete-
// account flow -- both need to know whether this account has a real
// password yet (false only for a "Sign in with Google" account that has
// never set one) without re-fetching settings just to find out.
let accountHasPassword = true;

function applyPasswordFormMode(hasPassword) {
  accountHasPassword = hasPassword;
  $('#settings-password-google-hint').classList.toggle('hidden', hasPassword);
  $('#settings-current-password-field').classList.toggle('hidden', !hasPassword);
  $('#settings-current-password').required = hasPassword;
  $('#settings-password-submit-btn').textContent = hasPassword ? 'Change password' : 'Set password';
}

async function loadSettings() {
  try {
    const settings = await api('/users/me/settings');

    $('#settings-display-name').value = state.me.display_name;
    $('#settings-username').value = state.me.username;
    $('#settings-private-toggle').checked = settings.is_private;
    $('#settings-activity-toggle').checked = !settings.hide_active_status;
    $('#settings-notif-likes').checked = settings.notif_likes;
    $('#settings-notif-comments').checked = settings.notif_comments;
    $('#settings-notif-follows').checked = settings.notif_follows;
    $('#settings-notif-mentions').checked = settings.notif_mentions;
    applyPasswordFormMode(settings.has_password !== false);

    renderMuteControls(settings);
    renderPhoneSettings(settings);
    // Reconciles with whatever's stored on the account (e.g. picked on
    // another device) without re-PATCHing the same value right back.
    setColorMode(settings.theme || 'dark', { persist: false });
  } catch (err) {
    showToast(err.message);
  }
}

// Settings > Phone number -- three states: verified (show the number +
// Remove), not yet verified (show the send-code form), or a code already
// in flight (the verify form -- but a fresh settings load always resets
// back to the send form, since loadSettings() only runs once per visit to
// the page, never mid-flow).
function renderPhoneSettings(settings) {
  $('#settings-phone-unconfigured').classList.add('hidden');
  $('#settings-phone-verify-form').classList.add('hidden');
  $('#settings-phone-send-error').textContent = '';
  $('#settings-phone-verify-error').textContent = '';
  if (settings.phone_verified) {
    $('#settings-phone-verified').classList.remove('hidden');
    $('#settings-phone-send-form').classList.add('hidden');
    $('#settings-phone-verified-number').textContent = `+${settings.phone_country_code || ''} ${settings.phone || ''}`;
  } else {
    $('#settings-phone-verified').classList.add('hidden');
    $('#settings-phone-send-form').classList.remove('hidden');
  }
}

// Blocked accounts now live in their own modal (opened from a single
// "Blocked accounts" row in Settings > Privacy) instead of always being
// rendered inline on the Settings page, so the list is only fetched when
// the person actually wants to see it.
function renderBlockedList(list, items) {
  list.innerHTML = '';
  if (items.length === 0) {
    list.innerHTML = '<div class="empty-state" style="padding:10px 0;">No blocked accounts.</div>';
    return;
  }
  items.forEach((person) => {
    const row = document.createElement('div');
    row.className = 'settings-blocked-row';
    row.innerHTML = `
      <span class="avatar avatar-sm"></span>
      <span class="settings-blocked-names"><b>${escapeHtml(person.display_name)}</b><span>@${escapeHtml(person.username)}</span></span>
      <button type="button" class="secondary-btn unblock-btn">Unblock</button>`;
    paintAvatar(row.querySelector('.avatar'), person);
    row.querySelector('.unblock-btn').addEventListener('click', async () => {
      try {
        await api(`/users/${person.username}/block`, { method: 'POST' });
        row.remove();
        if ($$('.settings-blocked-row', list).length === 0) {
          list.innerHTML = '<div class="empty-state" style="padding:10px 0;">No blocked accounts.</div>';
        }
      } catch (err) { showToast(err.message); }
    });
    list.appendChild(row);
  });
}

async function openBlockedAccountsModal() {
  const list = $('#blocked-accounts-list');
  list.innerHTML = '<div class="empty-state">Loading&hellip;</div>';
  $('#blocked-accounts-modal').classList.remove('hidden');
  try {
    const data = await api('/users/me/blocked');
    renderBlockedList(list, data.items);
  } catch (err) {
    list.innerHTML = emptyState('i-close', err.message);
  }
}

$('#settings-blocked-row').addEventListener('click', openBlockedAccountsModal);
$('#blocked-accounts-close-x').addEventListener('click', () => $('#blocked-accounts-modal').classList.add('hidden'));
$('#blocked-accounts-modal').addEventListener('click', (e) => {
  if (e.target.id === 'blocked-accounts-modal') $('#blocked-accounts-modal').classList.add('hidden');
});

// Restricted accounts: same self-contained-modal pattern as Blocked
// accounts above (see src/restricts.js for what Restrict actually does --
// unlike Block, it's one-directional and silent, so there's no
// confirmation dialog here, just an instant toggle).
function renderRestrictedList(list, items) {
  list.innerHTML = '';
  if (items.length === 0) {
    list.innerHTML = '<div class="empty-state" style="padding:10px 0;">No restricted accounts.</div>';
    return;
  }
  items.forEach((person) => {
    const row = document.createElement('div');
    row.className = 'settings-blocked-row';
    row.innerHTML = `
      <span class="avatar avatar-sm"></span>
      <span class="settings-blocked-names"><b>${escapeHtml(person.display_name)}</b><span>@${escapeHtml(person.username)}</span></span>
      <button type="button" class="secondary-btn unblock-btn">Unrestrict</button>`;
    paintAvatar(row.querySelector('.avatar'), person);
    row.querySelector('.unblock-btn').addEventListener('click', async () => {
      try {
        await api(`/users/${person.username}/restrict`, { method: 'POST' });
        row.remove();
        if ($$('.settings-blocked-row', list).length === 0) {
          list.innerHTML = '<div class="empty-state" style="padding:10px 0;">No restricted accounts.</div>';
        }
      } catch (err) { showToast(err.message); }
    });
    list.appendChild(row);
  });
}

async function openRestrictedAccountsModal() {
  const list = $('#restricted-accounts-list');
  list.innerHTML = '<div class="empty-state">Loading&hellip;</div>';
  $('#restricted-accounts-modal').classList.remove('hidden');
  try {
    const data = await api('/users/me/restricted');
    renderRestrictedList(list, data.items);
  } catch (err) {
    list.innerHTML = emptyState('i-close', err.message);
  }
}

$('#settings-restricted-row').addEventListener('click', openRestrictedAccountsModal);
$('#restricted-accounts-close-x').addEventListener('click', () => $('#restricted-accounts-modal').classList.add('hidden'));
$('#restricted-accounts-modal').addEventListener('click', (e) => {
  if (e.target.id === 'restricted-accounts-modal') $('#restricted-accounts-modal').classList.add('hidden');
});

// ---- Mute notifications (a simple duration picker — mutes everything, no
// per-type sub-options). Picking a duration from the dropdown mutes
// immediately; there's no separate "confirm" step, since picking the
// duration IS the action. ----
function renderMuteControls(settings) {
  const summary = $('#settings-mute-summary');
  const unmuteBtn = $('#settings-unmute-btn');
  const select = $('#mute-duration-select');
  select.value = ''; // always shows the "Mute for…" placeholder, not a stale duration
  if (settings.notif_muted_until) {
    summary.textContent = `Muted until ${new Date(settings.notif_muted_until).toLocaleString([], { hour: '2-digit', minute: '2-digit', month: 'short', day: 'numeric' })}`;
    unmuteBtn.classList.remove('hidden');
  } else {
    summary.textContent = 'Not muted';
    unmuteBtn.classList.add('hidden');
  }
}

$('#mute-duration-select').addEventListener('change', async (e) => {
  const minutes = Number(e.target.value);
  // "Until I turn it back on" is minutes=0, stored as a far-future
  // timestamp (100 years out) rather than a magic null, so the same
  // notif_muted_until > Date.now() check on the server works for every
  // case without a separate "indefinite" flag.
  const until = minutes > 0 ? Date.now() + minutes * 60000 : Date.now() + 100 * 365 * 24 * 60 * 60000;
  try {
    const settings = await api('/users/me/settings', {
      method: 'PATCH',
      body: JSON.stringify({ notif_muted_until: until, notif_muted_types: [] }),
    });
    renderMuteControls(settings);
    showToast('Notifications muted.', 'success');
  } catch (err) {
    e.target.value = '';
    showToast(err.message);
  }
});

$('#settings-unmute-btn').addEventListener('click', async () => {
  try {
    const settings = await api('/users/me/settings', { method: 'PATCH', body: JSON.stringify({ notif_muted_until: null }) });
    renderMuteControls(settings);
    showToast('Notifications unmuted.', 'success');
  } catch (err) {
    showToast(err.message);
  }
});

$('#settings-private-toggle').addEventListener('change', async (e) => {
  try {
    await api('/users/me/settings', { method: 'PATCH', body: JSON.stringify({ is_private: e.target.checked }) });
  } catch (err) {
    e.target.checked = !e.target.checked;
    showToast(err.message);
  }
});

$('#settings-activity-toggle').addEventListener('change', async (e) => {
  try {
    // The switch reads "Show activity status" (on = visible), but the
    // server stores the inverse flag.
    await api('/users/me/settings', { method: 'PATCH', body: JSON.stringify({ hide_active_status: !e.target.checked }) });
  } catch (err) {
    e.target.checked = !e.target.checked;
    showToast(err.message);
  }
});

['likes', 'comments', 'follows', 'mentions'].forEach((key) => {
  $(`#settings-notif-${key}`).addEventListener('change', async (e) => {
    try {
      await api('/users/me/settings', { method: 'PATCH', body: JSON.stringify({ [`notif_${key}`]: e.target.checked }) });
    } catch (err) {
      e.target.checked = !e.target.checked;
      showToast(err.message);
    }
  });
});

$('#settings-profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#settings-profile-error');
  errEl.textContent = '';
  try {
    const updated = await api('/users/me', {
      method: 'PATCH',
      body: JSON.stringify({
        display_name: $('#settings-display-name').value.trim(),
        username: $('#settings-username').value.trim(),
      }),
    });
    const usernameChanged = state.me.username !== updated.username;
    state.me = { ...state.me, ...updated };
    $('#me-name').textContent = state.me.display_name;
    $('#rail-profile-link').href = `#/u/${state.me.username}`;
    showToast('Profile updated.', 'success');
    if (usernameChanged) location.hash = `#/settings`;
  } catch (err) {
    errEl.textContent = err.message;
  }
});

$('#settings-password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#settings-password-error');
  errEl.textContent = '';
  try {
    await api('/users/me/change-password', {
      method: 'POST',
      body: JSON.stringify({
        current_password: accountHasPassword ? $('#settings-current-password').value : undefined,
        new_password: $('#settings-new-password').value,
      }),
    });
    $('#settings-password-form').reset();
    // They just set a real password for the first time -- switch the form
    // back to normal "change password" mode instead of waiting on a full
    // settings reload to notice.
    applyPasswordFormMode(true);
    showToast(accountHasPassword ? 'Password updated.' : 'Password set — you can now log in with your username and password too.', 'success');
  } catch (err) {
    errEl.textContent = err.message;
  }
});

function currentPhoneChannel() {
  const checked = document.querySelector('input[name="settings-phone-channel"]:checked');
  return checked ? checked.value : 'sms';
}

$('#settings-phone-send-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#settings-phone-send-error');
  errEl.textContent = '';
  const countryCode = $('#settings-phone-country').value.trim();
  const phoneNumber = $('#settings-phone-number').value.trim();
  const channel = currentPhoneChannel();
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    const result = await api('/phone/send-otp', {
      method: 'POST',
      body: JSON.stringify({ countryCode, phoneNumber, channel }),
    });
    if (result.configured === false) {
      $('#settings-phone-unconfigured').classList.remove('hidden');
      e.target.classList.add('hidden');
      return;
    }
    $('#settings-phone-sent-hint').textContent = `Code sent via ${channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} to +${countryCode} ${phoneNumber}.`;
    e.target.classList.add('hidden');
    $('#settings-phone-verify-form').classList.remove('hidden');
    $('#settings-phone-code').value = '';
    $('#settings-phone-code').focus();
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#settings-phone-verify-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#settings-phone-verify-error');
  errEl.textContent = '';
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await api('/phone/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ code: $('#settings-phone-code').value.trim() }),
    });
    showToast('Phone number verified.', 'success');
    await loadSettings();
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#settings-phone-resend-btn').addEventListener('click', async () => {
  const errEl = $('#settings-phone-verify-error');
  errEl.textContent = '';
  const countryCode = $('#settings-phone-country').value.trim();
  const phoneNumber = $('#settings-phone-number').value.trim();
  const channel = currentPhoneChannel();
  try {
    await api('/phone/send-otp', { method: 'POST', body: JSON.stringify({ countryCode, phoneNumber, channel }) });
    showToast('Code resent.', 'success');
  } catch (err) {
    errEl.textContent = err.message;
  }
});

$('#settings-phone-remove-btn').addEventListener('click', async () => {
  const ok = await uiConfirm('Remove your verified phone number from this account?', { title: 'Remove phone number?', confirmLabel: 'Remove' });
  if (!ok) return;
  try {
    await api('/phone', { method: 'DELETE' });
    showToast('Phone number removed.', 'success');
    await loadSettings();
  } catch (err) {
    showToast(err.message);
  }
});

$('#settings-logout-btn').addEventListener('click', logout);

$('#settings-delete-account-btn').addEventListener('click', async () => {
  const ok = await uiConfirm(
    "This permanently deletes your account and everything tied to it — posts, messages, follows. There's no undo.",
    { title: 'Delete your account?', confirmLabel: 'Delete account', danger: true }
  );
  if (!ok) return;
  // A Google-only account has no password to type in the first place, so
  // don't ask for one -- being logged in already confirms it's them.
  let password = '';
  if (accountHasPassword) {
    password = await uiPrompt('Enter your password to confirm:');
    if (password === null) return;
  }
  try {
    await api('/users/me', { method: 'DELETE', body: JSON.stringify({ password }) });
    logout();
  } catch (err) {
    showToast(err.message);
  }
});

// ==================== Stories & Highlights ====================
const STORY_DURATION_MS = 5000;
const STORY_COLORS = ['#7c5cff', '#22d3c5', '#ec4899', '#fbbf24', '#0ea5e9', '#be185d', '#059669', '#4338ca'];

// Text overlay styling — an Instagram-style font/color picker, since story
// text used to always render in one fixed look with no way to change it.
const STORY_FONTS = [
  { id: 'classic', label: 'Classic', family: "'Inter', sans-serif", weight: 700 },
  { id: 'bold', label: 'Bold', family: "'Poppins', sans-serif", weight: 800 },
  { id: 'serif', label: 'Elegant', family: "'Playfair Display', serif", weight: 700 },
  { id: 'typewriter', label: 'Typewriter', family: "'Special Elite', monospace", weight: 400 },
  { id: 'handwriting', label: 'Handwriting', family: "'Caveat', cursive", weight: 700 },
  { id: 'script', label: 'Script', family: "'Pacifico', cursive", weight: 400 },
];
const STORY_TEXT_COLORS = ['#ffffff', '#000000', '#ff4d6d', '#fbbf24', '#22d3c5', '#7c5cff', '#ec4899', '#0ea5e9'];
const STORY_TEXT_SIZE_MIN = 14;
const STORY_TEXT_SIZE_MAX = 60;
function storyFontFamily(id) { return (STORY_FONTS.find((f) => f.id === id) || STORY_FONTS[0]).family; }
function storyFontWeight(id) { return (STORY_FONTS.find((f) => f.id === id) || STORY_FONTS[0]).weight; }

// { groups: [{user, stories}], groupIndex, storyIndex, timer, mode: 'feed'|'highlight', highlightId? }
let storyViewerState = null;
let storyCreateFile = null;
let storyCreateColor = STORY_COLORS[0];
let storyOverlays = []; // [{ uid, type: 'text'|'sticker', content, x, y, rotation, scale, color }]
const STORY_DURATION_OPTIONS = [5, 10, 15];
let storyCreateDuration = 5;
const STORY_STICKERS = ['😂', '❤️', '🔥', '😮', '🎉', '👏', '💯', '✨', '😍', '🥳', '😎', '🙌'];
let highlightEditId = null;
let highlightPickerStories = [];
let highlightSelectedIds = new Set();

// ---- Story tray (top of feed) ----
async function loadStoryTray() {
  try {
    const data = await api('/stories/feed');
    renderStoryTray(data);
  } catch (err) {
    // non-critical — an empty tray is fine, no need to surface an error banner here
  }
}

function renderStoryTray(data) {
  const tray = $('#story-tray');
  tray.innerHTML = '';

  const hasMine = !!(data.mine && data.mine.stories.length > 0);
  const mineBtn = document.createElement('button');
  mineBtn.type = 'button';
  mineBtn.className = 'story-tray-item';
  mineBtn.innerHTML = `
    <span class="story-ring${hasMine && data.mine.has_unseen ? ' unseen' : ''}">
      <span class="avatar story-ring-avatar"></span>
      <span class="story-add-badge" title="Add to your story">+</span>
    </span>
    <span class="story-tray-label">Your Story</span>
  `;
  paintAvatar(mineBtn.querySelector('.story-ring-avatar'), state.me);
  // The small "+" badge always opens the composer (Instagram-style, so
  // you can keep adding even once you already have an active story);
  // tapping the rest of the tile opens the viewer when you have one.
  mineBtn.querySelector('.story-add-badge').addEventListener('click', (e) => {
    e.stopPropagation();
    openCreateStoryModal();
  });
  mineBtn.addEventListener('click', () => {
    if (hasMine) openStoryTrayAt([data.mine, ...data.items], 0);
    else openCreateStoryModal();
  });
  tray.appendChild(mineBtn);

  data.items.forEach((group, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'story-tray-item';
    btn.innerHTML = `
      <span class="story-ring${group.has_unseen ? ' unseen' : ''}">
        <span class="avatar story-ring-avatar"></span>
      </span>
      <span class="story-tray-label"></span>
    `;
    paintAvatar(btn.querySelector('.story-ring-avatar'), group.user);
    btn.querySelector('.story-tray-label').textContent = group.user.display_name;
    btn.addEventListener('click', () => openStoryTrayAt(data.items, i));
    tray.appendChild(btn);
  });
}

// ---- Story viewer ----
function openStoryTrayAt(groups, groupIndex, storyIndex = 0) {
  storyViewerState = { groups, groupIndex, storyIndex, timer: null, mode: 'feed' };
  $('#story-viewer-overlay').classList.remove('hidden');
  renderCurrentStory();
}

// Opens the specific story a chat message references (a story reaction or
// reply), same as tapping it on Instagram. The story may since have
// expired or been deleted, so this tries the likeliest owner(s) and falls
// back to a plain toast rather than pretending it's still there.
async function openStoryRefFromMessage(m) {
  const candidates = [];
  if (threadOther && threadOther.username) candidates.push(threadOther.username);
  if (state.me && state.me.username) candidates.push(state.me.username);
  for (const uname of candidates) {
    try {
      const data = await api(`/stories/${uname}`);
      const idx = data.items.findIndex((s) => s.id === m.story_ref_id);
      if (idx !== -1) {
        openStoryTrayAt([{ user: data.user, stories: data.items }], 0, idx);
        return;
      }
    } catch (e) {
      // try the next candidate
    }
  }
  showToast('This story is no longer available.');
}

function currentStoryGroup() { return storyViewerState.groups[storyViewerState.groupIndex]; }
function currentStory() { return currentStoryGroup().stories[storyViewerState.storyIndex]; }

function renderCurrentStory() {
  if (!storyViewerState) return;
  clearTimeout(storyViewerState.timer);
  const group = currentStoryGroup();
  const story = currentStory();
  const mine = group.user.id === state.me.id;

  const barsEl = $('#story-progress-bars');
  barsEl.innerHTML = '';
  group.stories.forEach((s, i) => {
    const bar = document.createElement('div');
    bar.className = 'story-progress-bar';
    if (i < storyViewerState.storyIndex) bar.classList.add('done');
    if (i === storyViewerState.storyIndex) {
      bar.classList.add('active');
      bar.style.setProperty('--story-duration', `${(s.duration_seconds || 5) * 1000}ms`);
    }
    bar.innerHTML = '<div class="story-progress-bar-fill"></div>';
    barsEl.appendChild(bar);
  });

  paintAvatar($('#story-viewer-avatar'), group.user);
  $('#story-viewer-name').textContent = group.user.display_name;
  $('#story-viewer-time').textContent = `${timeAgo(story.created_at)} ago`;
  $('#story-viewer-author-link').href = `#/u/${group.user.username}`;
  $('#story-viewer-author-link').onclick = () => closeStoryViewer();

  const isHighlight = storyViewerState.mode === 'highlight';
  $('#story-viewer-delete-btn').classList.toggle('hidden', !(mine && !isHighlight));
  $('#story-viewer-delete-btn').onclick = () => deleteCurrentStory();
  $('#story-viewer-edit-highlight-btn').classList.toggle('hidden', !(mine && isHighlight));
  $('#story-viewer-edit-highlight-btn').onclick = () => {
    const hid = storyViewerState.highlightId;
    closeStoryViewer();
    openHighlightModal(hid);
  };

  const mediaEl = $('#story-viewer-media');
  mediaEl.innerHTML = '';
  if (story.media_url) {
    const img = document.createElement('img');
    img.src = story.media_url;
    mediaEl.appendChild(img);
  } else {
    const slide = document.createElement('div');
    slide.className = 'story-text-slide';
    slide.style.background = story.bg_color || '#7c5cff';
    slide.textContent = story.text_content || '';
    mediaEl.appendChild(slide);
  }

  if (Array.isArray(story.overlays)) {
    story.overlays.forEach((o) => {
      const el = document.createElement('div');
      el.className = `story-overlay-item ${o.type === 'text' ? 'text-overlay' : 'sticker-overlay'}`;
      el.style.left = `${o.x}%`;
      el.style.top = `${o.y}%`;
      if (o.rotation) el.style.transform = `translate(-50%, -50%) rotate(${o.rotation}deg)`;
      el.textContent = o.content;
      if (o.type === 'text') {
        el.style.fontFamily = storyFontFamily(o.font);
        el.style.fontWeight = storyFontWeight(o.font);
        el.style.color = o.color || '#ffffff';
        el.style.fontSize = `${o.fontSize || 22}px`;
      }
      mediaEl.appendChild(el);
    });
  }

  updateStoryViewerMusic(story.music_track, story.music_x, story.music_y, story.music_start, story.music_end);

  const viewersBtn = $('#story-viewer-viewers-btn');
  if (mine && !isHighlight) {
    viewersBtn.classList.remove('hidden');
    viewersBtn.innerHTML = `<svg class="icon icon-xs"><use href="#i-user"/></svg> ${story.view_count || 0} viewed`;
    viewersBtn.onclick = () => openStoryViewersList(story.id);
  } else {
    viewersBtn.classList.add('hidden');
  }

  // Reacting/replying only makes sense on someone else's live story — not
  // your own (there's no one to send it to) and not highlight playback
  // (those are a saved replay, not a live thing to respond to).
  $('#story-viewer-footer').classList.toggle('hidden', mine || isHighlight);
  $('#story-reply-input').value = '';
  $('#story-reply-form').dataset.storyId = story.id;
  $$('.story-reaction-btn').forEach((btn) => { btn.dataset.storyId = story.id; btn.classList.remove('sent'); });

  // Live feed stories get marked viewed (skips your own and highlight
  // playback — a highlight is already-public replay material, not
  // something that needs its own view-tracking pass).
  if (!mine && !isHighlight) {
    api(`/stories/${story.id}/view`, { method: 'POST' }).catch(() => {});
  }

  const durationMs = (story.duration_seconds || 5) * 1000;
  storyViewerState.remainingMs = durationMs;
  storyViewerState.startedAt = Date.now();
  storyViewerState.timer = setTimeout(() => advanceStory(1), durationMs);
}

function advanceStory(dir) {
  if (!storyViewerState) return;
  clearTimeout(storyViewerState.timer);
  const group = currentStoryGroup();
  const si = storyViewerState.storyIndex + dir;
  if (si >= 0 && si < group.stories.length) {
    storyViewerState.storyIndex = si;
    renderCurrentStory();
    return;
  }
  const gi = storyViewerState.groupIndex + dir;
  if (gi < 0 || gi >= storyViewerState.groups.length) {
    closeStoryViewer();
    return;
  }
  storyViewerState.groupIndex = gi;
  storyViewerState.storyIndex = dir > 0 ? 0 : storyViewerState.groups[gi].stories.length - 1;
  renderCurrentStory();
}

// ---- Story background music (plays while a story with an attached track
// is open, stopped/replaced on advance/close) ----
const storyViewerAudio = new Audio();
// Looping is handled manually below (within the trimmed [start, end]
// window) rather than via the native loop flag, since a trimmed clip needs
// to jump back to `start`, not to 0.
let storyMusicMuted = false;

function updateStoryViewerMusic(track, musicX, musicY, musicStart, musicEnd) {
  storyViewerAudio.pause();
  storyViewerAudio.ontimeupdate = null;
  const badge = $('#story-viewer-music-badge');
  if (!track) {
    badge.classList.add('hidden');
    return;
  }
  badge.classList.remove('hidden');
  // Always shown at the same fixed top-center spot (matches the composer,
  // which no longer lets the song badge be dragged around) — musicX/musicY
  // are kept in the story payload for older saved stories but no longer
  // drive the badge's position.
  badge.style.left = '';
  badge.style.top = '';
  badge.style.transform = '';
  $('#story-viewer-music-label').textContent = `${track.title} · ${track.artist}`;
  $('#story-viewer-music-svg').setAttribute('href', storyMusicMuted ? '#i-music-play' : '#i-music-pause');
  storyViewerAudio.src = track.url;
  const start = musicStart || 0;
  const end = musicEnd != null ? musicEnd : (track.duration || null);
  storyViewerAudio.currentTime = start;
  storyViewerAudio.muted = storyMusicMuted;
  // Loop within the trimmed window (Instagram-style) — just the picked
  // part of the song, not the whole track, for as long as the story stays
  // open (a short story replays the clip; a long one hears it loop).
  storyViewerAudio.ontimeupdate = () => {
    if (end != null && storyViewerAudio.currentTime >= end) storyViewerAudio.currentTime = start;
  };
  if (!storyMusicMuted) storyViewerAudio.play().catch(() => {});
}

$('#story-viewer-music-badge').addEventListener('click', (e) => {
  e.stopPropagation();
  storyMusicMuted = !storyMusicMuted;
  storyViewerAudio.muted = storyMusicMuted;
  $('#story-viewer-music-svg').setAttribute('href', storyMusicMuted ? '#i-music-play' : '#i-music-pause');
  if (!storyMusicMuted) storyViewerAudio.play().catch(() => {});
});

function closeStoryViewer() {
  if (storyViewerState) clearTimeout(storyViewerState.timer);
  const wasFeed = storyViewerState && storyViewerState.mode === 'feed';
  storyViewerState = null;
  $('#story-viewer-overlay').classList.add('hidden');
  storyViewerAudio.pause();
  $('#story-viewer-music-badge').classList.add('hidden');
  if (wasFeed) loadStoryTray();
}

$('#story-viewer-close-btn').addEventListener('click', closeStoryViewer);
$('#story-viewer-prev-zone').addEventListener('click', () => advanceStory(-1));
$('#story-viewer-next-zone').addEventListener('click', () => advanceStory(1));
document.addEventListener('keydown', (e) => {
  if (!storyViewerState) return;
  if (e.key === 'Escape') closeStoryViewer();
  else if (e.key === 'ArrowLeft') advanceStory(-1);
  else if (e.key === 'ArrowRight') advanceStory(1);
});

async function deleteCurrentStory() {
  const story = currentStory();
  const ok = await uiConfirm('Delete this story? This cannot be undone.', { title: 'Delete story?', confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  try {
    await api(`/stories/${story.id}`, { method: 'DELETE' });
    showToast('Story deleted.', 'success');
    const group = currentStoryGroup();
    group.stories.splice(storyViewerState.storyIndex, 1);
    if (group.stories.length === 0) {
      closeStoryViewer();
    } else {
      if (storyViewerState.storyIndex >= group.stories.length) storyViewerState.storyIndex = group.stories.length - 1;
      renderCurrentStory();
    }
  } catch (err) {
    showToast(err.message);
  }
}

// Pausing/resuming the auto-advance timer whenever a sub-panel (viewers
// list, reactions, reply) opens on top of the story is what keeps the
// story from silently auto-advancing (or closing entirely, on the last
// story) out from under that panel while the user is reading it. This also
// freezes the visual progress bar (it's a CSS animation, so the JS timer
// pausing alone didn't stop it from visibly still counting down while, say,
// the user was typing a reply) and resumes both from the exact point they
// left off, rather than restarting the bar at 0.
function activeStoryBarFill() {
  return document.querySelector('#story-progress-bars .story-progress-bar.active .story-progress-bar-fill');
}
function pauseStoryTimer() {
  if (!storyViewerState || !storyViewerState.timer) return;
  clearTimeout(storyViewerState.timer);
  storyViewerState.timer = null;
  const elapsed = Date.now() - (storyViewerState.startedAt || Date.now());
  storyViewerState.remainingMs = Math.max(0, (storyViewerState.remainingMs || STORY_DURATION_MS) - elapsed);
  const fill = activeStoryBarFill();
  if (fill) fill.style.animationPlayState = 'paused';
}
function resumeStoryTimer() {
  if (!storyViewerState) return;
  clearTimeout(storyViewerState.timer);
  storyViewerState.startedAt = Date.now();
  const remaining = storyViewerState.remainingMs != null ? storyViewerState.remainingMs : STORY_DURATION_MS;
  storyViewerState.timer = setTimeout(() => advanceStory(1), remaining);
  const fill = activeStoryBarFill();
  if (fill) fill.style.animationPlayState = 'running';
}

async function openStoryViewersList(storyId) {
  pauseStoryTimer();
  try {
    const data = await api(`/stories/${storyId}/viewers`);
    const list = $('#story-viewers-list');
    list.innerHTML = '';
    if (data.items.length === 0) {
      list.innerHTML = emptyState('i-user', 'No views yet.');
    } else {
      data.items.forEach((v) => {
        const row = document.createElement('div');
        row.className = 'person-row';
        row.innerHTML = `
          <a href="#/u/${v.username}" class="person-link">
            <span class="avatar avatar-sm"></span>
            <span class="person-names"><span class="person-display-name"></span><span class="person-username">@${escapeHtml(v.username)}</span></span>
          </a>
        `;
        paintAvatar(row.querySelector('.avatar'), v);
        row.querySelector('.person-display-name').textContent = v.display_name;
        list.appendChild(row);
      });
    }
    $('#story-viewers-modal').classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
    resumeStoryTimer();
  }
}
$('#story-viewers-close-x').addEventListener('click', () => {
  $('#story-viewers-modal').classList.add('hidden');
  resumeStoryTimer();
});

// ---- Story reactions + replies ----
// Feedback on tap is more than the toast: the tapped emoji visibly pops on
// the button (retriggered every tap, not just the first) and a copy of it
// floats up the screen and fades out, Instagram-style, so it's obvious the
// reaction actually sent even if you don't read the toast text.
function flyStoryReaction(btn) {
  const viewer = btn.closest('.story-viewer');
  if (!viewer) return;
  const viewerBox = viewer.getBoundingClientRect();
  const btnBox = btn.getBoundingClientRect();
  const flyer = document.createElement('span');
  flyer.className = 'story-reaction-flyer';
  flyer.textContent = btn.dataset.emoji;
  flyer.style.left = `${btnBox.left - viewerBox.left + btnBox.width / 2}px`;
  flyer.style.top = `${btnBox.top - viewerBox.top}px`;
  viewer.appendChild(flyer);
  flyer.addEventListener('animationend', () => flyer.remove());
}
$$('.story-reaction-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const storyId = btn.dataset.storyId;
    if (!storyId) return;
    btn.classList.remove('sent');
    void btn.offsetWidth; // reflow so the pop animation replays on every tap, not just the first
    btn.classList.add('sent');
    flyStoryReaction(btn);
    try {
      await api(`/stories/${storyId}/react`, { method: 'POST', body: JSON.stringify({ emoji: btn.dataset.emoji }) });
      showToast(`Sent ${btn.dataset.emoji}`, 'success');
    } catch (err) {
      showToast(err.message);
    }
  });
});

$('#story-reply-input').addEventListener('focus', pauseStoryTimer);
$('#story-reply-input').addEventListener('blur', () => {
  if (!$('#story-reply-input').value.trim()) resumeStoryTimer();
});

$('#story-reply-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#story-reply-input');
  const storyId = e.target.dataset.storyId;
  const body = input.value.trim();
  if (!body || !storyId) return;
  try {
    await api(`/stories/${storyId}/reply`, { method: 'POST', body: JSON.stringify({ body }) });
    input.value = '';
    showToast('Reply sent.', 'success');
    resumeStoryTimer();
  } catch (err) {
    showToast(err.message);
  }
});

// ---- Create story modal ----
function openCreateStoryModal() {
  storyCreateFile = null;
  storyCreateColor = STORY_COLORS[0];
  storyOverlays = [];
  $('#story-photo-input').value = '';
  $('#story-photo-preview').classList.add('hidden');
  $('#story-photo-preview-img').src = '';
  $('#story-text-input').value = '';
  $('#story-text-preview').style.background = storyCreateColor;
  buildStoryColorSwatches();
  switchStoryCreateTab('photo');
  $('#story-overlay-layer').innerHTML = '';
  $('#story-sticker-picker').classList.add('hidden');
  hideStoryTextStyleToolbar();
  buildStoryStickerPicker();
  storyCreateDuration = 5;
  buildStoryDurationOptions();
  $('#create-story-modal').classList.remove('hidden');
}

// ---- Story composer overlays (draggable text/stickers) ----
let storyOverlayUid = 0;
// { uid, pointerId, startX, startY, moved } — tracked globally (not via
// setPointerCapture) so a plain tap/double-tap on a text overlay still
// synthesizes normal click/dblclick events for entering edit mode; only
// once the pointer actually moves past a small threshold does it count
// as a drag.
let storyOverlayDrag = null;
const STORY_DRAG_THRESHOLD = 4;

// A drag "target" is a real overlay (text/sticker, from storyOverlays).
// The song badge used to be draggable too (a synthetic target backed by
// storySongX/Y), but it's now pinned to a fixed spot in both the composer
// and the viewer, so only real overlays go through this anymore.
function storyDragTarget(uid) {
  const el = document.querySelector(`.story-overlay-item[data-uid="${uid}"]`);
  const overlay = storyOverlays.find((o) => o.uid === uid);
  return overlay ? { el, pos: overlay } : null;
}

document.addEventListener('pointermove', (e) => {
  if (!storyOverlayDrag || storyOverlayDrag.pointerId !== e.pointerId) return;
  const dx = e.clientX - storyOverlayDrag.startX;
  const dy = e.clientY - storyOverlayDrag.startY;
  if (!storyOverlayDrag.moved && Math.hypot(dx, dy) < STORY_DRAG_THRESHOLD) return;
  storyOverlayDrag.moved = true;
  const target = storyDragTarget(storyOverlayDrag.uid);
  const wrap = $('#story-canvas-wrap');
  if (!target || !target.el || !wrap) return;
  target.el.classList.add('dragging');
  moveOverlayTo(target.pos, target.el, wrap.getBoundingClientRect(), e.clientX, e.clientY);
});
function endStoryOverlayDrag() {
  if (!storyOverlayDrag) return;
  const target = storyDragTarget(storyOverlayDrag.uid);
  if (target && target.el) target.el.classList.remove('dragging');
  storyOverlayDrag = null;
}
document.addEventListener('pointerup', endStoryOverlayDrag);
document.addEventListener('pointercancel', endStoryOverlayDrag);

function addStoryOverlay(type, content) {
  const overlay = { uid: ++storyOverlayUid, type, content, x: 50, y: 50, rotation: 0, scale: 1 };
  if (type === 'text') {
    overlay.font = 'classic';
    overlay.color = '#ffffff';
    overlay.fontSize = 22;
  }
  storyOverlays.push(overlay);
  renderStoryOverlayItem(overlay);
  return overlay;
}
function applyTextOverlayStyle(overlay, span) {
  if (!span) return;
  span.style.fontFamily = storyFontFamily(overlay.font);
  span.style.fontWeight = storyFontWeight(overlay.font);
  span.style.color = overlay.color || '#ffffff';
  span.style.fontSize = `${overlay.fontSize || 22}px`;
}

function renderStoryOverlayItem(overlay) {
  const el = document.createElement('div');
  el.className = `story-overlay-item ${overlay.type === 'text' ? 'text-overlay' : 'sticker-overlay'}`;
  el.dataset.uid = overlay.uid;
  el.style.left = `${overlay.x}%`;
  el.style.top = `${overlay.y}%`;

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'story-overlay-remove';
  removeBtn.title = 'Remove';
  removeBtn.innerHTML = '<svg class="icon" style="width:11px;height:11px;"><use href="#i-close"/></svg>';
  removeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    storyOverlays = storyOverlays.filter((o) => o.uid !== overlay.uid);
    el.remove();
  });

  let textSpan = null;
  if (overlay.type === 'text') {
    textSpan = document.createElement('span');
    textSpan.textContent = overlay.content;
    applyTextOverlayStyle(overlay, textSpan);
    // Starts non-editable (plain, draggable text); double-click re-enters
    // edit mode. Editing and dragging are mutually exclusive gestures on
    // the same element, so a pointerdown while actively editing places the
    // caret instead of starting a drag.
    textSpan.addEventListener('input', () => { overlay.content = textSpan.textContent; });
    textSpan.addEventListener('blur', (e) => {
      // A click on the style toolbar (e.g. the native color-picker input,
      // which has to take real focus to open) blurs the span too — don't
      // treat that as "done editing", or picking a color would instantly
      // exit edit mode and hide the very toolbar being used.
      if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#story-text-style-toolbar')) return;
      textSpan.contentEditable = 'false';
      el.classList.remove('editing');
      hideStoryTextStyleToolbar();
      if (!textSpan.textContent.trim()) {
        storyOverlays = storyOverlays.filter((o) => o.uid !== overlay.uid);
        el.remove();
      }
    });
    textSpan.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      enterOverlayEditMode(el, textSpan, overlay);
    });
    el.appendChild(textSpan);
    el.appendChild(removeBtn);
  } else {
    el.textContent = overlay.content;
    el.appendChild(removeBtn);
  }

  // No setPointerCapture here on purpose — capturing on every pointerdown
  // (even a plain, no-movement tap) hijacks the browser's native click/
  // dblclick synthesis, which silently broke double-click-to-edit. Actual
  // dragging is handled by the document-level listeners above, gated by
  // a movement threshold; this handler just arms it.
  el.addEventListener('pointerdown', (e) => {
    if (e.target === removeBtn || removeBtn.contains(e.target)) return;
    if (textSpan && textSpan.isContentEditable) return; // let caret placement happen instead of dragging
    storyOverlayDrag = { uid: overlay.uid, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false };
  });

  $('#story-overlay-layer').appendChild(el);
}

function enterOverlayEditMode(el, span, overlay) {
  span.contentEditable = 'true';
  el.classList.add('editing');
  const range = document.createRange();
  range.selectNodeContents(span);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  span.focus();
  if (overlay) showStoryTextStyleToolbar(overlay, span);
}

// ---- Story text style toolbar (font / color / size) ----
let activeStoryTextOverlay = null; // { overlay, span }
function buildStoryTextStyleToolbar() {
  const fontsWrap = $('#story-font-swatches');
  fontsWrap.innerHTML = '';
  STORY_FONTS.forEach((f) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'story-font-swatch';
    btn.dataset.font = f.id;
    btn.textContent = 'Aa ' + f.label;
    btn.style.fontFamily = f.family;
    btn.style.fontWeight = f.weight;
    btn.addEventListener('click', () => {
      if (!activeStoryTextOverlay) return;
      activeStoryTextOverlay.overlay.font = f.id;
      applyTextOverlayStyle(activeStoryTextOverlay.overlay, activeStoryTextOverlay.span);
      updateStoryTextStyleToolbarActive();
    });
    fontsWrap.appendChild(btn);
  });
  const colorsWrap = $('#story-text-color-swatches');
  colorsWrap.innerHTML = '';
  STORY_TEXT_COLORS.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'story-text-color-swatch';
    btn.dataset.color = c;
    btn.style.background = c;
    btn.addEventListener('click', () => {
      if (!activeStoryTextOverlay) return;
      activeStoryTextOverlay.overlay.color = c;
      applyTextOverlayStyle(activeStoryTextOverlay.overlay, activeStoryTextOverlay.span);
      updateStoryTextStyleToolbarActive();
    });
    colorsWrap.appendChild(btn);
  });
  $('#story-text-color-input').addEventListener('input', (e) => {
    if (!activeStoryTextOverlay) return;
    activeStoryTextOverlay.overlay.color = e.target.value;
    applyTextOverlayStyle(activeStoryTextOverlay.overlay, activeStoryTextOverlay.span);
    updateStoryTextStyleToolbarActive();
  });
  $('#story-text-size-down').addEventListener('click', () => bumpStoryTextSize(-2));
  $('#story-text-size-up').addEventListener('click', () => bumpStoryTextSize(2));
}
buildStoryTextStyleToolbar();
// Buttons in the toolbar steal focus by default on mousedown, which would
// blur the contenteditable span being styled and instantly end edit mode
// before the click handler even runs. Suppress that for every toolbar
// control except the native color input, which needs real focus to open.
$('#story-text-style-toolbar').addEventListener('mousedown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  e.preventDefault();
});
function bumpStoryTextSize(delta) {
  if (!activeStoryTextOverlay) return;
  const { overlay, span } = activeStoryTextOverlay;
  overlay.fontSize = Math.min(STORY_TEXT_SIZE_MAX, Math.max(STORY_TEXT_SIZE_MIN, (overlay.fontSize || 22) + delta));
  applyTextOverlayStyle(overlay, span);
}
function updateStoryTextStyleToolbarActive() {
  if (!activeStoryTextOverlay) return;
  const { overlay } = activeStoryTextOverlay;
  $$('.story-font-swatch').forEach((b) => b.classList.toggle('active', b.dataset.font === overlay.font));
  $$('.story-text-color-swatch').forEach((b) => b.classList.toggle('active', b.dataset.color === overlay.color));
}
function showStoryTextStyleToolbar(overlay, span) {
  activeStoryTextOverlay = { overlay, span };
  $('#story-text-color-input').value = overlay.color || '#ffffff';
  updateStoryTextStyleToolbarActive();
  $('#story-text-style-toolbar').classList.remove('hidden');
}
function hideStoryTextStyleToolbar() {
  activeStoryTextOverlay = null;
  $('#story-text-style-toolbar').classList.add('hidden');
}

function moveOverlayTo(overlay, el, rect, clientX, clientY) {
  let x = ((clientX - rect.left) / rect.width) * 100;
  let y = ((clientY - rect.top) / rect.height) * 100;
  x = Math.min(96, Math.max(4, x));
  y = Math.min(96, Math.max(4, y));
  overlay.x = x;
  overlay.y = y;
  el.style.left = `${x}%`;
  el.style.top = `${y}%`;
}

function buildStoryStickerPicker() {
  const wrap = $('#story-sticker-picker');
  wrap.innerHTML = '';
  STORY_STICKERS.forEach((emoji) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = emoji;
    btn.addEventListener('click', () => {
      addStoryOverlay('sticker', emoji);
      wrap.classList.add('hidden');
    });
    wrap.appendChild(btn);
  });
}

$('#story-add-text-btn').addEventListener('click', () => {
  $('#story-sticker-picker').classList.add('hidden');
  const overlay = addStoryOverlay('text', 'Tap to edit');
  const wrapEl = document.querySelector(`.story-overlay-item[data-uid="${overlay.uid}"]`);
  const span = wrapEl && wrapEl.querySelector('span');
  if (wrapEl && span) enterOverlayEditMode(wrapEl, span, overlay);
});

$('#story-add-sticker-btn').addEventListener('click', () => {
  $('#story-sticker-picker').classList.toggle('hidden');
});


function switchStoryCreateTab(tab) {
  document.querySelectorAll('.story-create-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.storyTab === tab));
  $('#story-create-photo-pane').classList.toggle('hidden', tab !== 'photo');
  $('#story-create-text-pane').classList.toggle('hidden', tab !== 'text');
}

document.querySelectorAll('.story-create-tabs .tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchStoryCreateTab(btn.dataset.storyTab));
});

function buildStoryDurationOptions() {
  const wrap = $('#story-duration-options');
  wrap.innerHTML = '';
  STORY_DURATION_OPTIONS.forEach((secs) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `story-duration-option${secs === storyCreateDuration ? ' active' : ''}`;
    btn.textContent = `${secs}s`;
    btn.addEventListener('click', () => {
      storyCreateDuration = secs;
      wrap.querySelectorAll('.story-duration-option').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
    wrap.appendChild(btn);
  });
}

function buildStoryColorSwatches() {
  const wrap = $('#story-color-swatches');
  wrap.innerHTML = '';
  STORY_COLORS.forEach((color) => {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = `story-color-swatch${color === storyCreateColor ? ' active' : ''}`;
    sw.style.background = color;
    sw.addEventListener('click', () => {
      storyCreateColor = color;
      $('#story-text-preview').style.background = color;
      wrap.querySelectorAll('.story-color-swatch').forEach((s) => s.classList.remove('active'));
      sw.classList.add('active');
    });
    wrap.appendChild(sw);
  });
}

$('#story-photo-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  storyCreateFile = file;
  const reader = new FileReader();
  reader.onload = () => {
    $('#story-photo-preview-img').src = reader.result;
    $('#story-photo-preview').classList.remove('hidden');
  };
  reader.readAsDataURL(file);
});

$('#create-story-close-x').addEventListener('click', () => $('#create-story-modal').classList.add('hidden'));

$('#create-story-post-btn').addEventListener('click', async () => {
  const activeTab = document.querySelector('.story-create-tabs .tab-btn.active').dataset.storyTab;
  const btn = $('#create-story-post-btn');
  try {
    let payload;
    const overlaysOut = storyOverlays.map((o) => ({
      type: o.type, content: o.content, x: o.x, y: o.y, rotation: o.rotation || 0, scale: o.scale || 1,
      ...(o.type === 'text' ? { font: o.font, color: o.color, fontSize: o.fontSize } : {}),
    }));
    if (activeTab === 'photo') {
      if (!storyCreateFile) { showToast('Choose a photo first.'); return; }
      btn.disabled = true;
      const url = await uploadFile(storyCreateFile);
      payload = { media_url: url, overlays: overlaysOut };
    } else {
      const text = $('#story-text-input').value.trim();
      if (!text) { showToast('Write something first.'); return; }
      btn.disabled = true;
      payload = { text_content: text, bg_color: storyCreateColor, overlays: overlaysOut };
    }
    payload.duration_seconds = storyCreateDuration;
    await api('/stories', { method: 'POST', body: JSON.stringify(payload) });
    $('#create-story-modal').classList.add('hidden');
    showToast('Added to your story.', 'success');
    loadStoryTray();
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

// ---- Highlights (profile) ----
async function loadProfileHighlights(username, isMe) {
  const row = $('#profile-highlights');
  row.innerHTML = '';
  try {
    const data = await api(`/users/${username}/highlights`);
    if (isMe) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'highlight-item';
      addBtn.innerHTML = '<span class="highlight-cover add-new">+</span><span class="highlight-label">New</span>';
      addBtn.addEventListener('click', () => openHighlightModal(null));
      row.appendChild(addBtn);
    }
    data.items.forEach((h) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'highlight-item';
      btn.innerHTML = `
        <span class="highlight-cover">${h.cover_url ? `<img src="${h.cover_url}" alt="">` : ''}</span>
        <span class="highlight-label"></span>
      `;
      btn.querySelector('.highlight-label').textContent = h.title;
      btn.addEventListener('click', () => openHighlightViewerById(h.id, isMe));
      row.appendChild(btn);
    });
  } catch (err) {
    // non-critical
  }
}

async function openHighlightViewerById(highlightId, isMe) {
  try {
    const data = await api(`/highlights/${highlightId}`);
    if (data.stories.length === 0) { showToast('This highlight has no stories.'); return; }
    const ownerUser = state.currentProfileUser || state.me;
    storyViewerState = {
      groups: [{ user: ownerUser, stories: data.stories }],
      groupIndex: 0,
      storyIndex: 0,
      timer: null,
      mode: 'highlight',
      highlightId,
    };
    $('#story-viewer-overlay').classList.remove('hidden');
    renderCurrentStory();
  } catch (err) {
    showToast(err.message);
  }
}

async function openHighlightModal(highlightId) {
  highlightEditId = highlightId;
  $('#highlight-modal-title').textContent = highlightId ? 'Edit highlight' : 'New highlight';
  $('#highlight-delete-btn').classList.toggle('hidden', !highlightId);
  $('#highlight-title-input').value = '';
  highlightSelectedIds = new Set();

  try {
    const [minePool, existing] = await Promise.all([
      api('/stories/mine?all=1'),
      highlightId ? api(`/highlights/${highlightId}`) : Promise.resolve(null),
    ]);
    highlightPickerStories = minePool.items;
    if (existing) {
      $('#highlight-title-input').value = existing.title;
      existing.stories.forEach((s) => highlightSelectedIds.add(s.id));
    }
    renderHighlightPicker();
    $('#highlight-modal').classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
  }
}

function renderHighlightPicker() {
  const grid = $('#highlight-story-picker');
  grid.innerHTML = '';
  if (highlightPickerStories.length === 0) {
    grid.innerHTML = emptyState('i-image', "You haven't posted any stories yet.");
    return;
  }
  highlightPickerStories.forEach((s) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = `highlight-pick-item${highlightSelectedIds.has(s.id) ? ' selected' : ''}`;
    if (s.media_url) {
      cell.innerHTML = `<img src="${s.media_url}" alt=""><span class="highlight-pick-check">✓</span>`;
    } else {
      cell.style.background = s.bg_color || '#7c5cff';
      cell.innerHTML = `<span class="highlight-pick-text">${escapeHtml((s.text_content || '').slice(0, 40))}</span><span class="highlight-pick-check">✓</span>`;
    }
    cell.addEventListener('click', () => {
      if (highlightSelectedIds.has(s.id)) highlightSelectedIds.delete(s.id);
      else highlightSelectedIds.add(s.id);
      cell.classList.toggle('selected');
    });
    grid.appendChild(cell);
  });
}

$('#highlight-modal-close-x').addEventListener('click', () => $('#highlight-modal').classList.add('hidden'));

$('#highlight-save-btn').addEventListener('click', async () => {
  const title = $('#highlight-title-input').value.trim();
  if (!title) { showToast('Give it a title.'); return; }
  if (highlightSelectedIds.size === 0) { showToast('Pick at least one story.'); return; }
  const story_ids = Array.from(highlightSelectedIds);
  try {
    if (highlightEditId) {
      await api(`/highlights/${highlightEditId}`, { method: 'PATCH', body: JSON.stringify({ title, story_ids }) });
    } else {
      await api('/highlights', { method: 'POST', body: JSON.stringify({ title, story_ids }) });
    }
    $('#highlight-modal').classList.add('hidden');
    showToast('Saved.', 'success');
    if (state.currentProfileUser) loadProfileHighlights(state.currentProfileUser.username, true);
  } catch (err) {
    showToast(err.message);
  }
});

$('#highlight-delete-btn').addEventListener('click', async () => {
  if (!highlightEditId) return;
  const ok = await uiConfirm(
    'Delete this highlight? The stories in it are not deleted, just removed from this highlight.',
    { title: 'Delete highlight?', confirmLabel: 'Delete', danger: true }
  );
  if (!ok) return;
  try {
    await api(`/highlights/${highlightEditId}`, { method: 'DELETE' });
    $('#highlight-modal').classList.add('hidden');
    showToast('Highlight deleted.', 'success');
    if (state.currentProfileUser) loadProfileHighlights(state.currentProfileUser.username, true);
  } catch (err) {
    showToast(err.message);
  }
});

// ==================== Profile music ====================
// Nova's music picker: a small built-in library of original instrumental
// loops (see src/musicLibrary.js) rather than a real streaming catalog —
// there's no way to offer "every song on the internet" without a licensed
// music-API partnership, so this is the honest, actually-playable version.
// ---- Feed post music: plays automatically only while the post is on
// screen, muted by default (browsers block unmuted autoplay anyway, and
// it avoids blasting audio the instant you land on the feed) with a
// per-post mute/unmute toggle that applies globally, the way Reels does.
const feedAudio = new Audio();
// Looping is handled manually below (within the trimmed [start, end]
// window from the composer's song-trim picker) rather than via the native
// loop flag, since a trimmed clip needs to jump back to `start`, not to 0.
let feedMusicMuted = true;
let feedAudioWidgetEl = null;

function stopFeedAudio() {
  feedAudio.pause();
  feedAudio.ontimeupdate = null;
  if (feedAudioWidgetEl) feedAudioWidgetEl.classList.remove('playing');
  feedAudioWidgetEl = null;
}

function updateFeedMuteButton(btn) {
  btn.querySelector('.post-music-mute-svg use').setAttribute('href', feedMusicMuted ? '#i-sound-off' : '#i-sound-on');
  btn.title = feedMusicMuted ? 'Unmute' : 'Mute';
}

const feedMusicObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    const widget = entry.target;
    if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
      if (feedAudioWidgetEl === widget) return;
      stopFeedAudio();
      feedAudio.src = widget.dataset.trackUrl;
      const trimStart = Number(widget.dataset.trimStart) || 0;
      const trimEnd = widget.dataset.trimEnd ? Number(widget.dataset.trimEnd) : null;
      feedAudio.currentTime = trimStart;
      feedAudio.muted = feedMusicMuted;
      // No trim set (an untouched or pre-trim-feature post) → loop the
      // whole track natively, same as before. A trimmed post loops the
      // picked window manually instead (the native loop flag can't do
      // that, since it always jumps back to 0).
      feedAudio.loop = trimEnd == null;
      feedAudio.play().catch(() => {});
      feedAudio.ontimeupdate = () => {
        if (trimEnd != null && feedAudio.currentTime >= trimEnd) feedAudio.currentTime = trimStart;
      };
      feedAudioWidgetEl = widget;
      widget.classList.add('playing');
    } else if (feedAudioWidgetEl === widget) {
      stopFeedAudio();
    }
  });
}, { threshold: [0, 0.6] });

let musicTracksCache = null;
const previewAudio = new Audio();
let previewPlayingId = null;
let previewPlayingContext = null; // 'settings' | 'profile' | 'picker'

async function getMusicTracks(query) {
  if (!query) {
    if (musicTracksCache) return musicTracksCache;
    const data = await api('/music/tracks');
    musicTracksCache = data.items;
    return musicTracksCache;
  }
  const data = await api(`/music/tracks?q=${encodeURIComponent(query)}`);
  return data.items;
}

let previewPlayingEl = null; // the specific widget element, for 'post' context (many instances at once)

function stopMusicPreview() {
  previewAudio.pause();
  previewAudio.currentTime = 0;
  if ((previewPlayingContext === 'settings' || previewPlayingContext === 'picker') && previewPlayingId) {
    document.querySelectorAll(`.music-track-row[data-track-id="${previewPlayingId}"] .music-track-play-btn`).forEach((btn) => {
      btn.innerHTML = '<svg class="icon"><use href="#i-music-play"/></svg>';
    });
  } else if (previewPlayingContext === 'profile') {
    $('#profile-music-widget').classList.remove('playing');
    $('#profile-music-play-svg').setAttribute('href', '#i-music-play');
  } else if (previewPlayingContext === 'post' && previewPlayingEl) {
    previewPlayingEl.classList.remove('playing');
    const svg = previewPlayingEl.querySelector('.post-music-play-svg');
    if (svg) svg.setAttribute('href', '#i-music-play');
  }
  previewPlayingId = null;
  previewPlayingContext = null;
  previewPlayingEl = null;
}
previewAudio.addEventListener('ended', stopMusicPreview);

function toggleMusicPreview(track, context, el) {
  if (previewPlayingId === track.id && previewPlayingContext === context && (context !== 'post' || previewPlayingEl === el)) {
    stopMusicPreview();
    return;
  }
  stopMusicPreview();
  previewAudio.src = track.url;
  previewAudio.play().catch(() => {});
  previewPlayingId = track.id;
  previewPlayingContext = context;
  if (context === 'settings' || context === 'picker') {
    document.querySelectorAll(`.music-track-row[data-track-id="${track.id}"] .music-track-play-btn`).forEach((btn) => {
      btn.innerHTML = '<svg class="icon"><use href="#i-music-pause"/></svg>';
    });
  } else if (context === 'post' && el) {
    previewPlayingEl = el;
    el.classList.add('playing');
    const svg = el.querySelector('.post-music-play-svg');
    if (svg) svg.setAttribute('href', '#i-music-pause');
  } else {
    $('#profile-music-widget').classList.add('playing');
    $('#profile-music-play-svg').setAttribute('href', '#i-music-pause');
  }
}

// Builds one clickable track row shared by the settings list and the
// generic song picker modal — selecting it calls onSelect(track), while
// the little play button always just previews audio in place.
function buildMusicTrackRow(t, { selectedId, onSelect, context }) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = `music-track-row${t.id === selectedId ? ' selected' : ''}`;
  row.dataset.trackId = t.id;
  row.innerHTML = `
    <span class="music-track-play-btn" style="background:${t.color}"><svg class="icon"><use href="#i-music-play"/></svg></span>
    <span class="music-track-info">
      <span class="music-track-title-row"></span>
      <span class="music-track-mood"></span>
    </span>
    <span class="music-track-selected-badge">✓</span>
  `;
  row.querySelector('.music-track-title-row').textContent = t.title;
  row.querySelector('.music-track-mood').textContent = `${t.artist} · ${t.mood}`;
  row.querySelector('.music-track-play-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMusicPreview(t, context);
  });
  row.addEventListener('click', () => onSelect(t));
  return row;
}

// ---- Generic song picker modal (used by the story composer, and reusable
// anywhere else a "pick one track" flow is needed) ----
let musicPickerOnSelect = null;
let musicPickerSearchDebounce = null;

function openMusicPicker({ selectedId = null, onSelect }) {
  musicPickerOnSelect = onSelect;
  $('#music-picker-search').value = '';
  loadMusicPickerList(selectedId, '');
  $('#music-picker-modal').classList.remove('hidden');
}

async function loadMusicPickerList(selectedId, query) {
  const list = $('#music-picker-list');
  const empty = $('#music-picker-empty');
  list.innerHTML = '';
  try {
    const tracks = await getMusicTracks(query);
    empty.classList.toggle('hidden', tracks.length > 0);
    tracks.forEach((t) => {
      list.appendChild(
        buildMusicTrackRow(t, {
          selectedId,
          context: 'picker',
          onSelect: (track) => {
            stopMusicPreview();
            $('#music-picker-modal').classList.add('hidden');
            if (musicPickerOnSelect) musicPickerOnSelect(track);
          },
        })
      );
    });
  } catch (err) {
    list.innerHTML = emptyState('i-close', err.message);
  }
}

$('#music-picker-search').addEventListener('input', (e) => {
  clearTimeout(musicPickerSearchDebounce);
  const q = e.target.value.trim();
  musicPickerSearchDebounce = setTimeout(() => loadMusicPickerList(null, q), 200);
});
$('#music-picker-close-x').addEventListener('click', () => {
  stopMusicPreview();
  $('#music-picker-modal').classList.add('hidden');
});

// ---- Song trim picker (which part of the track plays), Instagram-style —
// shared by the story and post composers. Opens right after a track is
// picked; onConfirm gets {start, end} in seconds. A plain overlapping
// dual-range-input slider, not a hand-rolled drag widget, since that's
// exactly the kind of fiddly custom pointer code that made story text
// placement painful before this session's fixes.
const trimPreviewAudio = new Audio();
let trimPickerState = null; // { track, onConfirm }
let trimPreviewPlaying = false;

function formatTrimTime(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function clampTrimRange() {
  const startInput = $('#music-trim-start-range');
  const endInput = $('#music-trim-end-range');
  let start = Number(startInput.value);
  let end = Number(endInput.value);
  const max = Number(startInput.max) || 30;
  // Keep at least a 3-second window and correct ordering, same spirit as
  // Instagram's minimum clip length.
  if (end - start < 3) {
    if (document.activeElement === startInput) start = Math.min(start, Math.max(0, end - 3));
    else end = Math.min(max, Math.max(end, start + 3));
  }
  startInput.value = start;
  endInput.value = end;
  return { start, end, max };
}

function updateTrimVisuals() {
  const { start, end, max } = clampTrimRange();
  const fill = $('#music-trim-fill');
  fill.style.setProperty('--trim-start', `${(start / max) * 100}%`);
  fill.style.setProperty('--trim-end', `${100 - (end / max) * 100}%`);
  $('#music-trim-start-label').textContent = formatTrimTime(start);
  $('#music-trim-end-label').textContent = formatTrimTime(end);
  return { start, end };
}

function stopTrimPreview() {
  trimPreviewAudio.pause();
  trimPreviewPlaying = false;
  $('#music-trim-preview-btn').classList.remove('playing');
  $('#music-trim-preview-btn svg use').setAttribute('href', '#i-music-play');
}
function openMusicTrimPicker(track, { initialStart = 0, initialEnd = null, onConfirm }) {
  stopMusicPreview();
  stopTrimPreview();
  const duration = track.duration || 30;
  const startInput = $('#music-trim-start-range');
  const endInput = $('#music-trim-end-range');
  startInput.min = 0; startInput.max = duration;
  endInput.min = 0; endInput.max = duration;
  startInput.value = Math.min(initialStart || 0, Math.max(0, duration - 3));
  endInput.value = Math.min(initialEnd != null ? initialEnd : Math.min(15, duration), duration);
  $('#music-trim-track-label').textContent = `${track.title} · ${track.artist}`;
  trimPickerState = { track, onConfirm };
  updateTrimVisuals();
  $('#music-trim-modal').classList.remove('hidden');
}

[$('#music-trim-start-range'), $('#music-trim-end-range')].forEach((input) => {
  input.addEventListener('input', () => {
    stopTrimPreview();
    updateTrimVisuals();
  });
});

$('#music-trim-preview-btn').addEventListener('click', () => {
  if (!trimPickerState) return;
  if (trimPreviewPlaying) { stopTrimPreview(); return; }
  const { start, end } = updateTrimVisuals();
  trimPreviewAudio.src = trimPickerState.track.url;
  trimPreviewAudio.currentTime = start;
  trimPreviewAudio.play().catch(() => {});
  trimPreviewPlaying = true;
  $('#music-trim-preview-btn').classList.add('playing');
  $('#music-trim-preview-btn svg use').setAttribute('href', '#i-music-pause');
  const stopAtEnd = () => {
    if (trimPreviewAudio.currentTime >= end) {
      trimPreviewAudio.currentTime = start;
      trimPreviewAudio.play().catch(() => {});
    }
  };
  trimPreviewAudio.ontimeupdate = stopAtEnd;
});

$('#music-trim-close-x').addEventListener('click', () => {
  stopTrimPreview();
  $('#music-trim-modal').classList.add('hidden');
  trimPickerState = null;
});
$('#music-trim-cancel-btn').addEventListener('click', () => {
  stopTrimPreview();
  $('#music-trim-modal').classList.add('hidden');
  trimPickerState = null;
});
$('#music-trim-confirm-btn').addEventListener('click', () => {
  if (!trimPickerState) return;
  stopTrimPreview();
  const { start, end } = updateTrimVisuals();
  const { track, onConfirm } = trimPickerState;
  $('#music-trim-modal').classList.add('hidden');
  trimPickerState = null;
  onConfirm({ start, end, track });
});

function renderProfileMusicWidget(user) {
  const widget = $('#profile-music-widget');
  if (!user.music_track || user.blocked_by_viewer) {
    widget.classList.add('hidden');
    widget.onclick = null;
    return;
  }
  widget.classList.remove('hidden');
  $('#profile-music-title').textContent = user.music_track.title;
  $('#profile-music-artist').textContent = user.music_track.artist;
  widget.onclick = () => toggleMusicPreview(user.music_track, 'profile');
}

// ---- Boot ----
// A boot failure used to have only one outcome: silently strip the token
// and fall back to the login screen, even when the real cause was "the
// server is unreachable" rather than "this token is invalid" — which then
// looked like being logged out at random. Now a network/timeout failure
// shows a retry banner instead (token kept), and only a genuine auth
// rejection (401) clears the session.
function showBootError(message, retry) {
  const banner = document.createElement('div');
  banner.className = 'boot-error-banner';
  banner.innerHTML = `<p>${message}</p><button type="button" class="primary-btn">Retry</button>`;
  banner.querySelector('button').addEventListener('click', () => {
    banner.remove();
    retry();
  });
  document.body.appendChild(banner);
}

function hideBootLoading() {
  const el = $('#boot-loading');
  if (el) el.classList.add('hidden');
}

(async function init() {
  initGoogleSignIn();
  if (state.token) {
    try {
      await showApp();
      hideBootLoading();
      return;
    } catch (e) {
      const authFailure = e.status === 401 || /invalid|expired|unauthorized|401/i.test(e.message || '');
      if (authFailure) {
        localStorage.removeItem('pulse_token');
        state.token = null;
        $('#auth-screen').classList.remove('hidden');
        hideBootLoading();
      } else {
        showBootError(e.message || 'Could not reach the server.', () => location.reload());
        hideBootLoading();
      }
      return;
    }
  }
  $('#auth-screen').classList.remove('hidden');
  hideBootLoading();
})();

// A stray unhandled error anywhere else in the app (a rejected promise no
// one awaited, a bug in a click handler) used to fail silently — the UI
// would just stop responding to that one thing with no visible sign
// anything went wrong. Surface it instead of leaving the page looking
// frozen with no explanation.
window.addEventListener('unhandledrejection', (e) => {
  console.error('Unhandled promise rejection:', e.reason);
});
window.addEventListener('error', (e) => {
  console.error('Unhandled error:', e.error || e.message);
});
