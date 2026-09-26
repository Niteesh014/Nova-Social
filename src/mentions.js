const db = require('./db');

// Matches the same username shape auth.js enforces at registration
// (3-20 chars: letters, numbers, underscore), so we never notify on a
// stray "@" that isn't actually a valid handle.
const MENTION_RE = /@([a-zA-Z0-9_]{3,20})\b/g;

// Pulls unique, real usernames mentioned in a piece of text (post body,
// comment, DM). Returns full user rows so callers can both notify and
// exclude the author themselves without a second lookup.
async function extractMentionedUsers(text, excludeUserId) {
  if (!text) return [];
  const usernames = new Set();
  let match;
  MENTION_RE.lastIndex = 0;
  while ((match = MENTION_RE.exec(text))) usernames.add(match[1]);
  if (usernames.size === 0) return [];

  const placeholders = [...usernames].map(() => '?').join(',');
  const rows = await db.prepare(`SELECT id, username FROM users WHERE username IN (${placeholders})`).all(...usernames);
  return rows.filter((r) => r.id !== excludeUserId);
}

module.exports = { extractMentionedUsers, MENTION_RE };
