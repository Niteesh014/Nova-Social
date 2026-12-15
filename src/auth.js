const jwt = require('jsonwebtoken');
const db = require('./db');

const crypto = require('crypto');

// A fixed fallback secret would let anyone who has read this public repo
// forge a login token for any account. If JWT_SECRET is not set (or is
// still the placeholder), use a random secret for this run instead: the
// app still works locally, everyone just has to log in again after a restart.
const PLACEHOLDER_SECRETS = new Set(['dev-secret-change-me', 'change-me-to-a-long-random-string']);
let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || PLACEHOLDER_SECRETS.has(JWT_SECRET)) {
  JWT_SECRET = crypto.randomBytes(48).toString('hex');
  console.warn('[Nova] JWT_SECRET is not set — using a random secret for this run. '
    + 'Set JWT_SECRET in .env so logins survive restarts.');
}

function signToken(user) {
  return jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
}

// Touched on every authenticated request so "online / active Xm ago" has
// something real to show, without needing a websocket connection.
let touchStmt = null;
function touchActivity(userId) {
  if (!touchStmt) touchStmt = db.prepare('UPDATE users SET last_active_at = ? WHERE id = ?');
  // Fire-and-forget: this is a best-effort "last seen" ping, not something
  // worth making every authenticated request wait an extra network
  // round-trip on. Swallow any failure so it can never surface as an
  // unhandled rejection.
  touchStmt.run(Date.now(), userId).catch(() => {});
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    // A signature-valid token can still point at a user that no longer
    // exists — e.g. the database was reset/recreated (a fresh install, a
    // wiped dev db) while a browser still had an old token cached. Every
    // route downstream assumes req.user.id maps to a real row, so without
    // this check that combination crashed with a 500 (TypeError reading
    // .id off undefined) instead of a clean, recoverable 401 — which left
    // the app stuck on a "something went wrong" retry loop forever, since
    // retrying just resent the same stale token.
    const user = await db.prepare('SELECT id, username FROM users WHERE id = ?').get(payload.id);
    if (!user) return res.status(401).json({ error: 'Invalid or expired token' });
    req.user = user;
    touchActivity(req.user.id);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = { signToken, requireAuth, JWT_SECRET };
