const express = require('express');
const { isSafeUrl, checkOptionalUrl } = require('../urlSafety');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth } = require('../auth');
const { notify } = require('../notifications');
const { withCounts, serializePost } = require('./posts');
const { isBlockedEitherWay } = require('../blocks');
const { isRestricted } = require('../restricts');
const { isStrongPassword, WEAK_PASSWORD_MESSAGE } = require('../passwordPolicy');
const { asyncHandler } = require('../asyncHandler');
const { getTrack } = require('../musicLibrary');

const router = express.Router();

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// Parsed from the date's own y/m/d components (never through the server's
// local timezone) so the weekday shown is always the one that date fell
// on, everywhere.
function weekdayFromDateString(dateStr) {
  if (!dateStr) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return WEEKDAYS[dt.getUTCDay()];
}

async function publicUser(row, viewerId) {
  const follower_count = (await db.prepare('SELECT COUNT(*) c FROM follows WHERE followee_id = ?').get(row.id)).c;
  const following_count = (await db.prepare('SELECT COUNT(*) c FROM follows WHERE follower_id = ?').get(row.id)).c;
  const post_count = (await db.prepare('SELECT COUNT(*) c FROM posts WHERE author_id = ?').get(row.id)).c;
  const followed_by_viewer = viewerId
    ? !!await db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?').get(viewerId, row.id)
    : false;
  const request_pending = viewerId
    ? !!await db.prepare('SELECT 1 FROM follow_requests WHERE requester_id = ? AND target_id = ?').get(viewerId, row.id)
    : false;
  const blocked_by_viewer = viewerId
    ? !!await db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(viewerId, row.id)
    : false;
  // Restrict is one-directional and silent (see src/restricts.js) -- this
  // is only ever true from the restricter's own view of the account they
  // restricted; row.id never learns it from their own copy of this object.
  const restricted_by_viewer = viewerId ? await isRestricted(viewerId, row.id) : false;
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    bio: row.bio,
    avatar_url: row.avatar_url,
    follower_count,
    following_count,
    followed_by_viewer,
    request_pending,
    is_private: !!row.is_private,
    blocked_by_viewer,
    restricted_by_viewer,
    music_track_id: row.music_track_id || null,
    // A profile's chosen track is playable by anyone who opens the
    // profile — including a stranger looking at a private account, which
    // only gates posts/followers/following, never this — so it's resolved
    // here unconditionally rather than behind canViewPrivateContent.
    music_track: row.music_track_id ? getTrack(row.music_track_id) : null,
    post_count,
    last_active_at: row.last_active_at || null,
    is_close_friend: viewerId
      ? !!await db.prepare('SELECT 1 FROM close_friends WHERE owner_id = ? AND friend_id = ?').get(viewerId, row.id)
      : false,
    story_muted: viewerId
      ? !!await db.prepare('SELECT 1 FROM muted_stories WHERE user_id = ? AND muted_user_id = ?').get(viewerId, row.id)
      : false,
    gender: row.gender || null,
    birth_date: row.birth_date || null,
    birth_weekday: weekdayFromDateString(row.birth_date),
  };
}

// Whether viewerId is allowed to see ownerId's posts/full profile: the
// owner themselves always can, anyone can on a public account, and on a
// private account only an accepted follower can.
async function canViewPrivateContent(ownerRow, viewerId) {
  if (ownerRow.id === viewerId) return true;
  if (!ownerRow.is_private) return true;
  return !!await db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?').get(viewerId, ownerRow.id);
}

// Whether two accounts follow each other back -- the bar for seeing each
// other's last-seen/active status, same as Instagram: it's not enough to
// just be allowed to message someone (or, for a public account, to view
// their profile) -- both sides have to actually follow each other. A
// private account's follow only exists in `follows` once accepted, so this
// already covers "and it's not just a pending request" for free.
async function mutualFollow(aId, bId) {
  if (aId === bId) return true;
  const aFollowsB = !!await db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?').get(aId, bId);
  if (!aFollowsB) return false;
  return !!await db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?').get(bId, aId);
}

// IMPORTANT: specific routes must be registered before the generic
// '/:username' route, otherwise e.g. GET /api/users/search matches
// ':username' with username="search" instead.

router.get('/me', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json(await publicUser(row, req.user.id));
});

const USERNAME_RE = /^[a-zA-Z0-9_.]{3,24}$/;
const ALLOWED_GENDERS = new Set(['male', 'female', 'non_binary', 'other']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.patch('/me', requireAuth, async (req, res) => {
  const { display_name, bio, avatar_url, username, gender, birth_date } = req.body || {};
  if (avatar_url !== undefined && !checkOptionalUrl(avatar_url)) return res.status(400).json({ error: 'invalid avatar URL' });
  const current = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);

  const next_display_name = display_name !== undefined ? String(display_name).slice(0, 50) || current.display_name : current.display_name;
  const next_bio = bio !== undefined ? String(bio).slice(0, 160) : current.bio;
  const next_avatar = avatar_url !== undefined ? avatar_url : current.avatar_url;

  let next_username = current.username;
  if (username !== undefined && username !== current.username) {
    const candidate = String(username).trim();
    if (!USERNAME_RE.test(candidate)) {
      return res.status(400).json({ error: 'Username must be 3-24 characters: letters, numbers, underscores and periods only.' });
    }
    const clash = await db
      .prepare('SELECT 1 FROM users WHERE lower(username) = lower(?) AND id != ?')
      .get(candidate, req.user.id);
    if (clash) return res.status(400).json({ error: 'That username is already taken.' });
    next_username = candidate;
  }

  let next_gender = current.gender;
  if (gender !== undefined) {
    const candidate = String(gender || '').trim();
    if (candidate === '') next_gender = null;
    else if (ALLOWED_GENDERS.has(candidate)) next_gender = candidate;
    else return res.status(400).json({ error: 'Unrecognized gender value.' });
  }

  let next_birth_date = current.birth_date;
  if (birth_date !== undefined) {
    const candidate = String(birth_date || '').trim();
    if (candidate === '') next_birth_date = null;
    else if (DATE_RE.test(candidate) && !Number.isNaN(new Date(candidate).getTime())) next_birth_date = candidate;
    else return res.status(400).json({ error: 'Birth date must be a valid YYYY-MM-DD date.' });
  }

  await db.prepare('UPDATE users SET display_name = ?, bio = ?, avatar_url = ?, username = ?, gender = ?, birth_date = ? WHERE id = ?').run(
    next_display_name,
    next_bio,
    next_avatar,
    next_username,
    next_gender,
    next_birth_date,
    req.user.id
  );

  const updated = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json(await publicUser(updated, req.user.id));
});

// ---- Settings ----
const THEME_IDS = ['dark', 'light', 'midnight', 'aurora', 'sunset', 'blackhole', 'solarflare', 'deepspace', 'martian', 'lunar', 'galaxyswirl', 'ionstorm', 'cosmicdust', 'voidmono', 'obsidiangold'];

function settingsPayload(row) {
  let mutedTypes = [];
  try { mutedTypes = JSON.parse(row.notif_muted_types || '[]'); } catch (e) { mutedTypes = []; }
  const mutedUntil = row.notif_muted_until && row.notif_muted_until > Date.now() ? row.notif_muted_until : null;
  return {
    is_private: !!row.is_private,
    notif_likes: !!row.notif_likes,
    notif_comments: !!row.notif_comments,
    notif_follows: !!row.notif_follows,
    notif_mentions: !!row.notif_mentions,
    music_track_id: row.music_track_id || null,
    theme: row.theme || 'dark',
    notif_muted_until: mutedUntil,
    notif_muted_types: mutedTypes,
    hide_active_status: !!row.hide_active_status,
    // false only for a "Sign in with Google" account that has never set a
    // real password -- the settings page uses this to switch the password
    // form between "Change password" (needs the current one) and
    // "Set a password" (doesn't, because there isn't one yet).
    has_password: row.has_password === undefined || row.has_password === null ? true : !!row.has_password,
    phone: row.phone || null,
    phone_country_code: row.phone_country_code || null,
    phone_verified: !!row.phone_verified,
  };
}

router.get('/me/settings', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json(settingsPayload(row));
});

router.patch('/me/settings', requireAuth, async (req, res) => {
  const current = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const b = req.body || {};
  if (b.music_track_id !== undefined && b.music_track_id !== null && !getTrack(b.music_track_id)) {
    return res.status(400).json({ error: 'unknown track' });
  }
  if (b.theme !== undefined && !THEME_IDS.includes(b.theme)) {
    return res.status(400).json({ error: 'unknown theme' });
  }
  const next = {
    is_private: b.is_private !== undefined ? (b.is_private ? 1 : 0) : current.is_private,
    notif_likes: b.notif_likes !== undefined ? (b.notif_likes ? 1 : 0) : current.notif_likes,
    notif_comments: b.notif_comments !== undefined ? (b.notif_comments ? 1 : 0) : current.notif_comments,
    notif_follows: b.notif_follows !== undefined ? (b.notif_follows ? 1 : 0) : current.notif_follows,
    notif_mentions: b.notif_mentions !== undefined ? (b.notif_mentions ? 1 : 0) : current.notif_mentions,
    music_track_id: b.music_track_id !== undefined ? (b.music_track_id || null) : current.music_track_id,
    theme: b.theme !== undefined ? b.theme : current.theme,
    notif_muted_until: b.notif_muted_until !== undefined ? b.notif_muted_until : current.notif_muted_until,
    notif_muted_types: b.notif_muted_types !== undefined ? JSON.stringify(b.notif_muted_types || []) : current.notif_muted_types,
    hide_active_status: b.hide_active_status !== undefined ? (b.hide_active_status ? 1 : 0) : current.hide_active_status,
  };
  await db.prepare(
    `UPDATE users SET is_private = ?, notif_likes = ?, notif_comments = ?, notif_follows = ?, notif_mentions = ?,
     music_track_id = ?, theme = ?, notif_muted_until = ?, notif_muted_types = ?, hide_active_status = ? WHERE id = ?`
  ).run(
    next.is_private, next.notif_likes, next.notif_comments, next.notif_follows, next.notif_mentions,
    next.music_track_id, next.theme, next.notif_muted_until, next.notif_muted_types, next.hide_active_status, req.user.id
  );

  // Turning an account private doesn't retroactively kick out existing
  // followers (matches Instagram) — only future follow attempts need
  // approval. Nothing else to reconcile here.
  const updated = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json(settingsPayload(updated));
});

router.post('/me/change-password', requireAuth, asyncHandler(async (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!new_password) return res.status(400).json({ error: 'a new password is required' });
  if (!isStrongPassword(new_password)) return res.status(400).json({ error: WEAK_PASSWORD_MESSAGE });

  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);

  // A "Sign in with Google" account has no real password to check against
  // (its password_hash is just a random, never-shared placeholder) -- so
  // for those, this is "set my first password" rather than "change my
  // password", and there's nothing to verify before accepting the new one.
  if (user.has_password) {
    if (!current_password) return res.status(400).json({ error: 'current password is required' });
    const ok = await bcrypt.compare(current_password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'current password is incorrect' });
  }

  const password_hash = await bcrypt.hash(new_password, 10);
  await db.prepare('UPDATE users SET password_hash = ?, has_password = 1 WHERE id = ?').run(password_hash, req.user.id);
  res.json({ ok: true });
}));

router.delete('/me', requireAuth, asyncHandler(async (req, res) => {
  const { password } = req.body || {};
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  // A Google-only account (has_password = 0) has no real password to
  // confirm with -- being logged in (requireAuth already checked that) is
  // the only confirmation available for those, same as everywhere else in
  // the app they're never asked for a password they were never given.
  if (user.has_password) {
    if (!password) return res.status(400).json({ error: 'password is required to delete your account' });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'password is incorrect' });
  }

  // Foreign keys are declared ON DELETE CASCADE, so this one delete takes
  // every post, like, comment, follow, notification, message, story, etc.
  // that references this user with it.
  await db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
  res.json({ ok: true });
}));

// ---- Blocking ----
router.get('/me/blocked', requireAuth, async (req, res) => {
  const rows = await db
    .prepare(`SELECT u.* FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC`)
    .all(req.user.id);
  res.json({ items: await Promise.all(rows.map((r) => publicUser(r, req.user.id))) });
});

router.post('/:username/block', requireAuth, async (req, res) => {
  const target = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!target) return res.status(404).json({ error: 'user not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: "can't block yourself" });

  const existing = await db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(req.user.id, target.id);
  if (existing) {
    await db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(req.user.id, target.id);
    return res.json({ blocked: false });
  }

  await db.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(req.user.id, target.id, Date.now());
  // Blocking severs any existing follow relationship and pending
  // requests in both directions — you shouldn't still "follow" someone
  // you just blocked, or vice versa.
  await db.prepare('DELETE FROM follows WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)').run(
    req.user.id, target.id, target.id, req.user.id
  );
  await db.prepare(
    'DELETE FROM follow_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)'
  ).run(req.user.id, target.id, target.id, req.user.id);
  res.json({ blocked: true });
});

// ---- Restricting (Instagram-style: one-directional, silent -- see
// src/restricts.js for exactly what it changes) ----
router.get('/me/restricted', requireAuth, async (req, res) => {
  const rows = await db
    .prepare(`SELECT u.* FROM restricts r JOIN users u ON u.id = r.restricted_id WHERE r.restricter_id = ? ORDER BY r.created_at DESC`)
    .all(req.user.id);
  res.json({ items: await Promise.all(rows.map((r) => publicUser(r, req.user.id))) });
});

router.post('/:username/restrict', requireAuth, async (req, res) => {
  const target = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!target) return res.status(404).json({ error: 'user not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: "can't restrict yourself" });

  const existing = await db.prepare('SELECT 1 FROM restricts WHERE restricter_id = ? AND restricted_id = ?').get(req.user.id, target.id);
  if (existing) {
    await db.prepare('DELETE FROM restricts WHERE restricter_id = ? AND restricted_id = ?').run(req.user.id, target.id);
    return res.json({ restricted: false });
  }

  // Unlike block, nothing else changes here -- restricting doesn't touch
  // the follow relationship, and the other person is never notified.
  await db.prepare('INSERT INTO restricts (restricter_id, restricted_id, created_at) VALUES (?, ?, ?)').run(req.user.id, target.id, Date.now());
  res.json({ restricted: true });
});

// ---- Private accounts: follow requests ----
router.get('/me/follow-requests', requireAuth, async (req, res) => {
  const rows = await db
    .prepare(
      `SELECT fr.id as request_id, fr.created_at as requested_at, u.* FROM follow_requests fr
       JOIN users u ON u.id = fr.requester_id WHERE fr.target_id = ? ORDER BY fr.created_at DESC`
    )
    .all(req.user.id);
  res.json({
    items: await Promise.all(
      rows.map(async (r) => ({ request_id: r.request_id, requested_at: r.requested_at, user: await publicUser(r, req.user.id) }))
    ),
  });
});

router.post('/follow-requests/:id/accept', requireAuth, async (req, res) => {
  const reqRow = await db.prepare('SELECT * FROM follow_requests WHERE id = ? AND target_id = ?').get(req.params.id, req.user.id);
  if (!reqRow) return res.status(404).json({ error: 'request not found' });
  await db.prepare('DELETE FROM follow_requests WHERE id = ?').run(reqRow.id);
  // Clears the actionable card out of Notifications now that it's resolved.
  await db.prepare('DELETE FROM notifications WHERE type = ? AND request_id = ?').run('follow_request', reqRow.id);
  await db.prepare('INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)').run(
    reqRow.requester_id, req.user.id, Date.now()
  );
  await notify({ recipientId: reqRow.requester_id, actorId: req.user.id, type: 'follow' });
  res.json({ ok: true });
});

router.post('/follow-requests/:id/decline', requireAuth, async (req, res) => {
  const reqRow = await db.prepare('SELECT * FROM follow_requests WHERE id = ? AND target_id = ?').get(req.params.id, req.user.id);
  if (!reqRow) return res.status(404).json({ error: 'request not found' });
  await db.prepare('DELETE FROM follow_requests WHERE id = ?').run(reqRow.id);
  await db.prepare('DELETE FROM notifications WHERE type = ? AND request_id = ?').run('follow_request', reqRow.id);
  res.json({ ok: true });
});

// ---- Close Friends: a private subset of your followers who can see
// "close friends only" stories, shown with the green ring on Instagram.
router.get('/me/close-friends', requireAuth, async (req, res) => {
  const rows = await db.prepare(
    `SELECT u.*, EXISTS(SELECT 1 FROM close_friends cf WHERE cf.owner_id = ? AND cf.friend_id = u.id) as is_close_friend
     FROM follows f JOIN users u ON u.id = f.follower_id
     WHERE f.followee_id = ? ORDER BY is_close_friend DESC, u.display_name ASC`
  ).all(req.user.id, req.user.id);
  res.json({
    items: await Promise.all(
      rows.map(async (r) => ({ ...(await publicUser(r, req.user.id)), is_close_friend: !!r.is_close_friend }))
    ),
  });
});

router.post('/:username/close-friend', requireAuth, async (req, res) => {
  const target = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!target) return res.status(404).json({ error: 'user not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: "can't add yourself" });
  const existing = await db.prepare('SELECT 1 FROM close_friends WHERE owner_id = ? AND friend_id = ?').get(req.user.id, target.id);
  if (existing) {
    await db.prepare('DELETE FROM close_friends WHERE owner_id = ? AND friend_id = ?').run(req.user.id, target.id);
    return res.json({ is_close_friend: false });
  }
  await db.prepare('INSERT INTO close_friends (owner_id, friend_id, created_at) VALUES (?, ?, ?)').run(req.user.id, target.id, Date.now());
  res.json({ is_close_friend: true });
});

// ---- Muting one account's stories, without unfollowing or muting all
// their notifications (Instagram's "Mute story" toggle).
router.post('/:username/mute-story', requireAuth, async (req, res) => {
  const target = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!target) return res.status(404).json({ error: 'user not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: "can't mute yourself" });
  const existing = await db.prepare('SELECT 1 FROM muted_stories WHERE user_id = ? AND muted_user_id = ?').get(req.user.id, target.id);
  if (existing) {
    await db.prepare('DELETE FROM muted_stories WHERE user_id = ? AND muted_user_id = ?').run(req.user.id, target.id);
    return res.json({ story_muted: false });
  }
  await db.prepare('INSERT INTO muted_stories (user_id, muted_user_id, created_at) VALUES (?, ?, ?)').run(req.user.id, target.id, Date.now());
  res.json({ story_muted: true });
});

router.get('/search', requireAuth, async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ items: [] });
  const like = `%${q}%`;
  const rows = await db
    .prepare(
      `SELECT * FROM users WHERE username LIKE ? OR display_name LIKE ? ORDER BY username ASC LIMIT 25`
    )
    .all(like, like);
  // Blocked-either-way accounts don't show up in search for either side —
  // matches how the rest of the app makes blocked users mutually invisible.
  const blockedFlags = await Promise.all(rows.map((r) => isBlockedEitherWay(r.id, req.user.id)));
  const visible = rows.filter((r, i) => r.id === req.user.id || !blockedFlags[i]);
  res.json({ items: await Promise.all(visible.map((r) => publicUser(r, req.user.id))) });
});

router.get('/suggested/for-me', requireAuth, async (req, res) => {
  const rows = await db
    .prepare(
      `SELECT * FROM users
       WHERE id != ?
         AND id NOT IN (SELECT followee_id FROM follows WHERE follower_id = ?)
       ORDER BY RANDOM()
       LIMIT 12`
    )
    .all(req.user.id, req.user.id);
  const blockedFlags = await Promise.all(rows.map((r) => isBlockedEitherWay(r.id, req.user.id)));
  const visible = rows.filter((r, i) => !blockedFlags[i]).slice(0, 5);
  res.json({ items: await Promise.all(visible.map((r) => publicUser(r, req.user.id))) });
});

// Blocking hides content in both directions, but not symmetrically at the
// profile-page level: the person who did the blocking can still open the
// blocked account's profile (limited, with an Unblock option — like
// Instagram/Twitter), while the person who GOT blocked sees a plain 404,
// as if the account doesn't exist.
async function theyBlockedMe(rowId, viewerId) {
  return !!await db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(rowId, viewerId);
}

router.get('/:username', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!row) return res.status(404).json({ error: 'user not found' });
  if (row.id !== req.user.id && await theyBlockedMe(row.id, req.user.id)) {
    return res.status(404).json({ error: 'user not found' });
  }
  const profile = await publicUser(row, req.user.id);
  profile.can_view_posts = (await canViewPrivateContent(row, req.user.id)) && !profile.blocked_by_viewer;
  res.json(profile);
});

router.get('/:username/posts', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!row) return res.status(404).json({ error: 'user not found' });
  if (row.id !== req.user.id && await theyBlockedMe(row.id, req.user.id)) {
    return res.status(404).json({ error: 'user not found' });
  }
  if (row.id !== req.user.id && await isBlockedEitherWay(row.id, req.user.id)) {
    return res.json({ items: [], private: false });
  }
  if (!await canViewPrivateContent(row, req.user.id)) {
    return res.json({ items: [], private: true });
  }
  const rawPosts = await db
    .prepare('SELECT * FROM posts WHERE author_id = ? ORDER BY created_at DESC')
    .all(row.id);
  const withCountsPosts = await Promise.all(rawPosts.map(withCounts));
  const posts = await Promise.all(withCountsPosts.map((p) => serializePost(p, req.user.id)));
  res.json({ items: posts });
});

// Highlight covers shown on the profile — like posts, gated by the same
// block/private rules (a highlight is just permanently-saved stories, so
// it inherits the owner's account privacy).
router.get('/:username/highlights', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!row) return res.status(404).json({ error: 'user not found' });
  if (row.id !== req.user.id && await theyBlockedMe(row.id, req.user.id)) {
    return res.status(404).json({ error: 'user not found' });
  }
  if (row.id !== req.user.id && await isBlockedEitherWay(row.id, req.user.id)) {
    return res.json({ items: [] });
  }
  if (!await canViewPrivateContent(row, req.user.id)) return res.json({ items: [] });
  const rows = await db
    .prepare(
      `SELECT h.*, (SELECT COUNT(*) FROM highlight_stories hs WHERE hs.highlight_id = h.id) as story_count
       FROM highlights h WHERE h.owner_id = ? ORDER BY h.sort_order ASC, h.created_at ASC`
    )
    .all(row.id);
  res.json({
    items: rows.map((r) => ({ id: r.id, title: r.title, cover_url: r.cover_url, story_count: r.story_count })),
  });
});

router.get('/:username/followers', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT id, is_private FROM users WHERE username = ?').get(req.params.username);
  if (!row) return res.status(404).json({ error: 'user not found' });
  if (!await canViewPrivateContent(row, req.user.id)) return res.json({ items: [], private: true });
  const rows = await db
    .prepare(
      `SELECT u.* FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.followee_id = ? ORDER BY f.created_at DESC`
    )
    .all(row.id);
  res.json({ items: await Promise.all(rows.map((r) => publicUser(r, req.user.id))) });
});

router.get('/:username/following', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT id, is_private FROM users WHERE username = ?').get(req.params.username);
  if (!row) return res.status(404).json({ error: 'user not found' });
  if (!await canViewPrivateContent(row, req.user.id)) return res.json({ items: [], private: true });
  const rows = await db
    .prepare(
      `SELECT u.* FROM follows f JOIN users u ON u.id = f.followee_id WHERE f.follower_id = ? ORDER BY f.created_at DESC`
    )
    .all(row.id);
  res.json({ items: await Promise.all(rows.map((r) => publicUser(r, req.user.id))) });
});

router.post('/:username/follow', requireAuth, async (req, res) => {
  const target = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!target) return res.status(404).json({ error: 'user not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: "can't follow yourself" });
  if (await isBlockedEitherWay(target.id, req.user.id)) return res.status(403).json({ error: 'not available' });

  const existing = await db
    .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?')
    .get(req.user.id, target.id);
  if (existing) {
    await db.prepare('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?').run(req.user.id, target.id);
    return res.json({ following: false, requested: false });
  }

  // A private account doesn't get followed instantly — a request goes
  // to them first, and only an accept turns it into a real follow.
  if (target.is_private) {
    const pending = await db
      .prepare('SELECT id FROM follow_requests WHERE requester_id = ? AND target_id = ?')
      .get(req.user.id, target.id);
    if (pending) {
      await db.prepare('DELETE FROM follow_requests WHERE id = ?').run(pending.id);
      // Withdrawing the request the same way accept/decline do -- otherwise
      // the target keeps seeing a dead Accept/Decline card in Signals that
      // 404s ("request not found") the moment they try to act on it.
      await db.prepare('DELETE FROM notifications WHERE type = ? AND request_id = ?').run('follow_request', pending.id);
      return res.json({ following: false, requested: false });
    }
    const inserted = await db
      .prepare('INSERT INTO follow_requests (requester_id, target_id, created_at) VALUES (?, ?, ?)')
      .run(req.user.id, target.id, Date.now());
    // Surfaces as an actionable Accept/Decline card in the target's
    // Notifications feed, not just a badge buried in Settings.
    await notify({ recipientId: target.id, actorId: req.user.id, type: 'follow_request', requestId: inserted.lastInsertRowid });
    return res.json({ following: false, requested: true });
  }

  await db.prepare('INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)').run(
    req.user.id,
    target.id,
    Date.now()
  );
  await notify({ recipientId: target.id, actorId: req.user.id, type: 'follow' });
  res.json({ following: true, requested: false });
});

module.exports = router;
module.exports.publicUser = publicUser;
module.exports.canViewPrivateContent = canViewPrivateContent;
module.exports.mutualFollow = mutualFollow;
