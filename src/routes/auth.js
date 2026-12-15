const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { signToken } = require('../auth');
const { asyncHandler } = require('../asyncHandler');
const { sendOtpEmail } = require('../mailer');
const { isStrongPassword, WEAK_PASSWORD_MESSAGE } = require('../passwordPolicy');

const router = express.Router();

const OTP_TTL_MS = 10 * 60 * 1000; // code valid for 10 minutes
const RESEND_COOLDOWN_MS = 60 * 1000; // 1 minute between sends
const MAX_ATTEMPTS = 5;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function genOtp() {
  return String(crypto.randomInt(100000, 1000000)); // 6 digits
}

// Step 1 of signup: request a verification code by email.
router.post('/signup/request-otp', asyncHandler(async (req, res) => {
  const { email } = req.body || {};
  if (!email || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'enter a valid email address' });
  }
  const normalized = email.trim().toLowerCase();

  const existingUser = await db.prepare('SELECT id FROM users WHERE email = ?').get(normalized);
  if (existingUser) return res.status(409).json({ error: 'an account with this email already exists' });

  const row = await db.prepare('SELECT * FROM signup_otps WHERE email = ?').get(normalized);
  const now = Date.now();
  if (row && now - row.last_sent_at < RESEND_COOLDOWN_MS) {
    const wait = Math.ceil((RESEND_COOLDOWN_MS - (now - row.last_sent_at)) / 1000);
    return res.status(429).json({ error: `wait ${wait}s before requesting another code` });
  }

  const otp = genOtp();
  await db.prepare(`
    INSERT INTO signup_otps (email, otp, expires_at, attempts, last_sent_at)
    VALUES (?, ?, ?, 0, ?)
    ON CONFLICT(email) DO UPDATE SET otp = excluded.otp, expires_at = excluded.expires_at, attempts = 0, last_sent_at = excluded.last_sent_at
  `).run(normalized, otp, now + OTP_TTL_MS, now);

  // Respond right away instead of waiting on the email to actually send —
  // the code is saved to the DB (and logged to the server console as a
  // fallback) above, so signup can proceed even if SMTP is slow, blocked,
  // or misconfigured. The email is sent in the background.
  sendOtpEmail(normalized, otp).catch((err) => {
    console.error('[Nova] Background OTP email send failed:', err.message);
  });
  res.json({ ok: true });
}));

// Step 2: verify the code and create the account in one go.
router.post('/register', asyncHandler(async (req, res) => {
  const { username, password, display_name, email, otp } = req.body || {};

  if (!email || !otp) {
    return res.status(400).json({ error: 'verify your email first' });
  }
  if (!username || !password) {
    return res.status(400).json({ error: 'username and password are required' });
  }
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
    return res.status(400).json({ error: 'username must be 3-20 chars: letters, numbers, underscore' });
  }
  if (!isStrongPassword(password)) {
    return res.status(400).json({ error: WEAK_PASSWORD_MESSAGE });
  }

  const normalized = email.trim().toLowerCase();
  const row = await db.prepare('SELECT * FROM signup_otps WHERE email = ?').get(normalized);
  if (!row) return res.status(400).json({ error: 'request a new verification code first' });
  if (Date.now() > row.expires_at) {
    await db.prepare('DELETE FROM signup_otps WHERE email = ?').run(normalized);
    return res.status(400).json({ error: 'code expired, request a new one' });
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    await db.prepare('DELETE FROM signup_otps WHERE email = ?').run(normalized);
    return res.status(400).json({ error: 'too many wrong attempts, request a new code' });
  }
  if (String(otp).trim() !== row.otp) {
    await db.prepare('UPDATE signup_otps SET attempts = attempts + 1 WHERE email = ?').run(normalized);
    return res.status(400).json({ error: 'incorrect code' });
  }

  const existingUsername = await db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existingUsername) return res.status(409).json({ error: 'username already taken' });

  const existingEmail = await db.prepare('SELECT id FROM users WHERE email = ?').get(normalized);
  if (existingEmail) return res.status(409).json({ error: 'an account with this email already exists' });

  const password_hash = await bcrypt.hash(password, 10);
  const info = await db
    .prepare('INSERT INTO users (username, display_name, password_hash, email, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(username, display_name || username, password_hash, normalized, Date.now());

  await db.prepare('DELETE FROM signup_otps WHERE email = ?').run(normalized);

  const user = { id: info.lastInsertRowid, username };
  const token = signToken(user);
  res.json({ token, user: { id: user.id, username, display_name: display_name || username } });
}));

// "Sign in with Google": the frontend uses Google Identity Services to get
// a signed ID token straight from Google (no page redirect), then just
// POSTs that token here. We verify it really came from Google and really
// was issued for *our* app (not some other site) by asking Google's own
// tokeninfo endpoint about it — same "call an HTTPS API instead of dealing
// with a fussier protocol ourselves" approach as the Resend email switch.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';

// Turns "niteesh.kumar99@gmail.com" (or a Google display name) into
// something that fits our existing username rules (3-20 chars, letters/
// numbers/underscore), then appends a number if that name's already taken
// — Google accounts don't come with a username, so we have to invent one.
async function uniqueUsernameFrom(seed) {
  let base = String(seed || 'user')
    .split('@')[0]
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');
  if (base.length < 3) base = (base + 'user').slice(0, 3);
  base = base.slice(0, 16);

  let candidate = base;
  let n = 0;
  // Practically this loop runs once almost always; the cap just guarantees
  // it can never spin forever if a name is wildly popular.
  while (n < 1000) {
    const taken = await db.prepare('SELECT id FROM users WHERE username = ?').get(candidate);
    if (!taken) return candidate;
    n += 1;
    candidate = `${base}${n}`.slice(0, 20);
  }
  return `${base}${Date.now()}`.slice(0, 20);
}

router.post('/google', asyncHandler(async (req, res) => {
  const { credential } = req.body || {};
  if (!credential) return res.status(400).json({ error: 'missing Google credential' });
  if (!GOOGLE_CLIENT_ID) {
    return res.status(500).json({ error: 'Google sign-in is not configured on the server yet' });
  }

  let payload;
  try {
    const resp = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!resp.ok) return res.status(401).json({ error: 'could not verify Google sign-in, try again' });
    payload = await resp.json();
  } catch (err) {
    return res.status(502).json({ error: 'could not reach Google to verify sign-in, try again' });
  }

  // `aud` must be OUR client id — otherwise this could be a valid Google
  // token issued for some completely different app that a malicious page
  // is trying to replay against us.
  if (payload.aud !== GOOGLE_CLIENT_ID) {
    return res.status(401).json({ error: 'invalid Google sign-in' });
  }
  if (payload.email_verified !== 'true' && payload.email_verified !== true) {
    return res.status(401).json({ error: 'your Google email is not verified' });
  }

  const googleId = payload.sub;
  const email = String(payload.email || '').trim().toLowerCase();
  const displayName = payload.name || (email ? email.split('@')[0] : 'New user');

  let user = await db.prepare('SELECT * FROM users WHERE google_id = ?').get(googleId);

  if (!user && email) {
    // Someone who already made a normal (password) Nova account with this
    // same email, now using "Sign in with Google" for the first time —
    // link it instead of creating a confusing second account.
    user = await db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (user) {
      await db.prepare('UPDATE users SET google_id = ? WHERE id = ?').run(googleId, user.id);
    }
  }

  if (!user) {
    // Brand new account, no password. `password_hash` is NOT NULL in the
    // schema, so we store a random, never-shared bcrypt hash as a
    // placeholder — nobody knows it, so it can never be used to log in,
    // and it keeps this row shaped exactly like every other user row.
    const placeholder = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    const username = await uniqueUsernameFrom(email || payload.name || 'user');
    // has_password = 0 marks this as a Google-only account with no real
    // password yet -- the settings page uses this to show "Set a password"
    // instead of "Change password", and to skip asking for a current
    // password (which doesn't exist) the first time they add one.
    const info = await db
      .prepare('INSERT INTO users (username, display_name, password_hash, email, google_id, has_password, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
      .run(username, displayName, placeholder, email || null, googleId, Date.now());
    user = { id: info.lastInsertRowid, username, display_name: displayName };
  }

  const token = signToken(user);
  res.json({ token, user: { id: user.id, username: user.username, display_name: user.display_name } });
}));

// Simple in-memory brute-force protection: at most LOGIN_MAX_FAILS failed
// logins per account name (and per IP) in a LOGIN_WINDOW_MS window.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 10;
const loginFails = new Map(); // key -> { count, first }

function tooManyFails(key) {
  const rec = loginFails.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > LOGIN_WINDOW_MS) { loginFails.delete(key); return false; }
  return rec.count >= LOGIN_MAX_FAILS;
}
function recordFail(key) {
  const rec = loginFails.get(key);
  if (!rec || Date.now() - rec.first > LOGIN_WINDOW_MS) loginFails.set(key, { count: 1, first: Date.now() });
  else rec.count += 1;
}

router.post('/login', asyncHandler(async (req, res) => {
  // Accepts either a username or an email address in the same field, so
  // existing accounts (username-only, from before email verification
  // existed) and new ones (which always have an email on file) both work.
  const { username, password } = req.body || {};
  if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'email/username and password are required' });
  }
  const identifier = username.trim();
  const keys = [`id:${identifier.toLowerCase()}`, `ip:${req.ip}`];
  if (keys.some(tooManyFails)) {
    return res.status(429).json({ error: 'too many failed attempts, try again in 15 minutes' });
  }
  const user = EMAIL_RE.test(identifier)
    ? await db.prepare('SELECT * FROM users WHERE email = ?').get(identifier.toLowerCase())
    : await db.prepare('SELECT * FROM users WHERE username = ?').get(identifier);
  if (!user) { keys.forEach(recordFail); return res.status(401).json({ error: 'invalid credentials' }); }

  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) { keys.forEach(recordFail); return res.status(401).json({ error: 'invalid credentials' }); }
  keys.forEach((k) => loginFails.delete(k));

  const token = signToken(user);
  res.json({ token, user: { id: user.id, username: user.username, display_name: user.display_name } });
}));

module.exports = router;
