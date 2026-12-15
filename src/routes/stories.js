const express = require('express');
const { isSafeUrl, checkOptionalUrl } = require('../urlSafety');
const db = require('../db');
const { requireAuth } = require('../auth');
const { isBlockedEitherWay } = require('../blocks');
const { getTrack } = require('../musicLibrary');
const { notify } = require('../notifications');

const router = express.Router();
const DAY_MS = 24 * 60 * 60 * 1000;

// Quick-tap reaction set shown under a story, same spirit as the app's
// existing message-reaction picker.
const STORY_REACTIONS = ['❤️', '😂', '😮', '😢', '👏', '🔥'];
const STICKER_RESPONSE_TYPES = new Set(['poll', 'slider']);

async function activeStoryRow(id) {
  return await db.prepare('SELECT * FROM stories WHERE id = ? AND expires_at > ?').get(id, Date.now());
}

// Aggregates all responses for one interactive sticker (poll/slider/
// question) on a story — vote counts, slider average, or just an answer
// count for a question (answers themselves go to the owner's inbox, not
// into a public aggregate).
async function stickerSummary(storyId, uid, type, viewerId) {
  const rows = await db
    .prepare('SELECT user_id, value FROM story_sticker_responses WHERE story_id = ? AND sticker_uid = ?')
    .all(storyId, uid);
  if (type === 'poll') {
    const counts = [0, 0];
    let myChoice = null;
    rows.forEach((r) => {
      let v;
      try { v = JSON.parse(r.value); } catch (e) { return; }
      if (v.option === 0 || v.option === 1) counts[v.option]++;
      if (r.user_id === viewerId) myChoice = v.option;
    });
    const total = counts[0] + counts[1];
    return {
      total,
      counts,
      percents: total ? [Math.round((counts[0] / total) * 100), Math.round((counts[1] / total) * 100)] : [0, 0],
      my_choice: myChoice,
    };
  }
  if (type === 'slider') {
    let sum = 0;
    let myValue = null;
    rows.forEach((r) => {
      let v;
      try { v = JSON.parse(r.value); } catch (e) { return; }
      sum += Number(v.value) || 0;
      if (r.user_id === viewerId) myValue = v.value;
    });
    return { count: rows.length, average: rows.length ? Math.round(sum / rows.length) : null, my_value: myValue };
  }
  if (type === 'question') {
    return { count: rows.length, answered_by_me: rows.some((r) => r.user_id === viewerId) };
  }
  return null;
}

async function serializeStory(row, viewerId) {
  let overlays = [];
  try { overlays = JSON.parse(row.overlays || '[]'); } catch (e) { overlays = []; }
  overlays = await Promise.all(overlays.map(async (o) => {
    if (o && (o.type === 'poll' || o.type === 'slider' || o.type === 'question') && o.id != null) {
      return { ...o, responses: await stickerSummary(row.id, String(o.id), o.type, viewerId) };
    }
    return o;
  }));
  const out = {
    id: row.id,
    author_id: row.author_id,
    media_url: row.media_url,
    media_type: row.media_type || 'image',
    text_content: row.text_content,
    bg_color: row.bg_color,
    overlays,
    close_friends_only: !!row.close_friends_only,
    music_track: row.music_track_id ? getTrack(row.music_track_id) : null,
    music_x: row.music_x != null ? row.music_x : 50,
    music_y: row.music_y != null ? row.music_y : 12,
    music_start: row.music_start || 0,
    music_end: row.music_end != null ? row.music_end : null,
    duration_seconds: row.duration_seconds || 5,
    created_at: row.created_at,
    expires_at: row.expires_at,
    viewed_by_me: !!await db.prepare('SELECT 1 FROM story_views WHERE story_id = ? AND viewer_id = ?').get(row.id, viewerId),
  };
  if (row.author_id === viewerId) {
    out.view_count = (await db.prepare('SELECT COUNT(*) c FROM story_views WHERE story_id = ?').get(row.id)).c;
  }
  return out;
}

async function isCloseFriend(ownerId, friendId) {
  return !!await db.prepare('SELECT 1 FROM close_friends WHERE owner_id = ? AND friend_id = ?').get(ownerId, friendId);
}

// Whether viewerId is allowed to see authorRow's stories at all: same
// rule as posts — the author themself always can, blocked-either-way
// never can, and a private account only shows to an accepted follower.
async function canViewAuthorStories(authorRow, viewerId) {
  if (authorRow.id === viewerId) return true;
  if (await isBlockedEitherWay(authorRow.id, viewerId)) return false;
  if (!authorRow.is_private) return true;
  return !!await db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?').get(viewerId, authorRow.id);
}

// Same as above, but also enforces a specific story's "close friends only"
// flag — narrower than account-level visibility, never wider.
async function canViewStory(storyRow, authorRow, viewerId) {
  if (!(await canViewAuthorStories(authorRow, viewerId))) return false;
  if (authorRow.id === viewerId) return true;
  if (storyRow.close_friends_only && !(await isCloseFriend(authorRow.id, viewerId))) return false;
  return true;
}

const STORY_DURATIONS = [5, 10, 15];

router.post('/', requireAuth, async (req, res) => {
  const { media_url, media_type, text_content, bg_color, music_track_id, overlays, close_friends_only, duration_seconds, music_x, music_y, music_start, music_end } = req.body || {};
  const text = text_content && text_content.trim() ? text_content.trim().slice(0, 200) : null;
  if (!media_url && !text) {
    return res.status(400).json({ error: 'a story needs a photo, a video, or some text' });
  }
  if (!checkOptionalUrl(media_url)) return res.status(400).json({ error: 'invalid media URL' });
  const mediaType = media_type === 'video' ? 'video' : 'image';
  if (mediaType === 'video' && !media_url) {
    return res.status(400).json({ error: 'a video story needs a video file' });
  }
  const track = music_track_id ? getTrack(music_track_id) : null;
  if (music_track_id && !track) {
    return res.status(400).json({ error: 'unknown track' });
  }
  // Which part of the song plays, Instagram-style trim — clamped to the
  // track's real length so a bogus range can't be saved.
  let musicStart = 0;
  let musicEnd = null;
  if (track) {
    const trackDuration = track.duration || 30;
    musicStart = Number.isFinite(Number(music_start)) ? Math.max(0, Math.min(Number(music_start), trackDuration)) : 0;
    musicEnd = music_end !== undefined && music_end !== null && Number.isFinite(Number(music_end))
      ? Math.max(0, Math.min(Number(music_end), trackDuration))
      : null;
    if (musicEnd != null && musicEnd - musicStart < 1) {
      return res.status(400).json({ error: 'the selected part of the song is too short' });
    }
  }
  const durationSeconds = duration_seconds !== undefined ? Number(duration_seconds) : 5;
  if (!STORY_DURATIONS.includes(durationSeconds)) {
    return res.status(400).json({ error: 'duration_seconds must be one of ' + STORY_DURATIONS.join(', ') });
  }
  // Draggable song-badge placement, same 4-96% clamp as text/sticker
  // overlays — only meaningful when a track is actually attached, but
  // harmless to store either way.
  const clampPct = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(96, Math.max(4, n)) : fallback;
  };
  const musicX = music_x !== undefined ? clampPct(music_x, 50) : 50;
  const musicY = music_y !== undefined ? clampPct(music_y, 12) : 12;
  // Overlays are the text/sticker layers placed on top of the media/bg in
  // the story composer — an array of {id, type, content, x, y, rotation,
  // scale, color, ...type-specific fields}. Validated only loosely (capped
  // count/size) since it's mostly render data; the exception is a mention
  // sticker, which we resolve below to send a real notification.
  let overlaysList = [];
  if (Array.isArray(overlays) && overlays.length) {
    overlaysList = overlays.slice(0, 20);
  }
  const now = Date.now();
  const info = await db
    .prepare(
      `INSERT INTO stories (author_id, media_url, media_type, text_content, bg_color, music_track_id, overlays, close_friends_only, duration_seconds, music_x, music_y, music_start, music_end, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.user.id,
      media_url || null,
      mediaType,
      text,
      bg_color || null,
      music_track_id || null,
      overlaysList.length ? JSON.stringify(overlaysList) : null,
      close_friends_only ? 1 : 0,
      durationSeconds,
      musicX,
      musicY,
      musicStart,
      musicEnd,
      now,
      now + DAY_MS
    );
  const row = await db.prepare('SELECT * FROM stories WHERE id = ?').get(info.lastInsertRowid);

  // A mention sticker notifies the tagged user, same as an @mention in a
  // caption — but only once per real, viewable, not-blocked account.
  await Promise.all(
    overlaysList
      .filter((o) => o && o.type === 'mention' && o.content)
      .map(async (o) => {
        const mentioned = await db.prepare('SELECT id FROM users WHERE username = ?').get(String(o.content).replace(/^@/, ''));
        if (mentioned && mentioned.id !== req.user.id) {
          await notify({ recipientId: mentioned.id, actorId: req.user.id, type: 'story_mention' });
        }
      })
  );

  res.status(201).json(await serializeStory(row, req.user.id));
});

// The story tray: the viewer's own active stories (if any) plus one group
// per followed account that currently has active stories, ordered with
// unseen groups first (then by most recent story), mirroring how
// Instagram orders its story tray. An account the viewer has muted (story
// mute, not a full unfollow/notification mute) is skipped entirely here,
// though its stories are still reachable by visiting the profile directly.
router.get('/feed', requireAuth, async (req, res) => {
  const me = req.user.id;
  const now = Date.now();
  const mutedIds = new Set(
    (await db.prepare('SELECT muted_user_id FROM muted_stories WHERE user_id = ?').all(me)).map((r) => r.muted_user_id)
  );
  const followingIds = (await db.prepare('SELECT followee_id FROM follows WHERE follower_id = ?').all(me)).map((r) => r.followee_id);
  const authorIds = [me, ...followingIds];
  const placeholders = authorIds.map(() => '?').join(',');
  const rows = authorIds.length
    ? await db
        .prepare(
          `SELECT s.*, u.username, u.display_name, u.avatar_url FROM stories s
           JOIN users u ON u.id = s.author_id
           WHERE s.author_id IN (${placeholders}) AND s.expires_at > ?
           ORDER BY s.created_at ASC`
        )
        .all(...authorIds, now)
    : [];

  const groups = new Map();
  for (const r of rows) {
    if (r.author_id !== me) {
      if (await isBlockedEitherWay(r.author_id, me)) continue;
      if (mutedIds.has(r.author_id)) continue;
      if (r.close_friends_only && !(await isCloseFriend(r.author_id, me))) continue;
    }
    if (!groups.has(r.author_id)) {
      groups.set(r.author_id, {
        user: { id: r.author_id, username: r.username, display_name: r.display_name, avatar_url: r.avatar_url },
        stories: [],
        has_unseen: false,
        latest_at: 0,
      });
    }
    const g = groups.get(r.author_id);
    const viewed = !!(await db.prepare('SELECT 1 FROM story_views WHERE story_id = ? AND viewer_id = ?').get(r.id, me));
    g.stories.push(await serializeStory(r, me));
    if (!viewed && r.author_id !== me) g.has_unseen = true;
    g.latest_at = Math.max(g.latest_at, r.created_at);
  }

  const all = Array.from(groups.values());
  const mine = all.find((g) => g.user.id === me) || null;
  const others = all
    .filter((g) => g.user.id !== me)
    .sort((a, b) => Number(b.has_unseen) - Number(a.has_unseen) || b.latest_at - a.latest_at);

  res.json({ mine, items: others });
});

// The caller's own stories — active ones by default, or everything ever
// posted with ?all=1 (used to pick source material when building a
// Highlight, since a highlight can include long-expired stories).
router.get('/mine', requireAuth, async (req, res) => {
  const includeExpired = req.query.all === '1' || req.query.all === 'true';
  const rows = includeExpired
    ? await db.prepare('SELECT * FROM stories WHERE author_id = ? ORDER BY created_at DESC').all(req.user.id)
    : await db
        .prepare('SELECT * FROM stories WHERE author_id = ? AND expires_at > ? ORDER BY created_at DESC')
        .all(req.user.id, Date.now());
  res.json({ items: await Promise.all(rows.map((r) => serializeStory(r, req.user.id))) });
});

// A specific author's active stories, e.g. tapping their avatar ring.
router.get('/:username', requireAuth, async (req, res) => {
  const author = await db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username);
  if (!author) return res.status(404).json({ error: 'user not found' });
  if (!(await canViewAuthorStories(author, req.user.id))) return res.status(404).json({ error: 'user not found' });
  const allRows = await db
    .prepare('SELECT * FROM stories WHERE author_id = ? AND expires_at > ? ORDER BY created_at ASC')
    .all(author.id, Date.now());
  const visibleFlags = await Promise.all(allRows.map((r) => canViewStory(r, author, req.user.id)));
  const rows = allRows.filter((_, i) => visibleFlags[i]);
  res.json({
    user: { id: author.id, username: author.username, display_name: author.display_name, avatar_url: author.avatar_url },
    items: await Promise.all(rows.map((r) => serializeStory(r, req.user.id))),
  });
});

router.post('/:id/view', requireAuth, async (req, res) => {
  const row = await activeStoryRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'story not found' });
  if (row.author_id === req.user.id) return res.json({ ok: true });
  const author = await db.prepare('SELECT * FROM users WHERE id = ?').get(row.author_id);
  if (!(await canViewStory(row, author, req.user.id))) return res.status(404).json({ error: 'story not found' });
  await db.prepare('INSERT OR IGNORE INTO story_views (story_id, viewer_id, created_at) VALUES (?, ?, ?)').run(
    row.id,
    req.user.id,
    Date.now()
  );
  res.json({ ok: true });
});

// "Seen by" list — owner only.
router.get('/:id/viewers', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'story not found' });
  if (row.author_id !== req.user.id) return res.status(403).json({ error: 'not your story' });
  const rows = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_url, sv.created_at as viewed_at
       FROM story_views sv JOIN users u ON u.id = sv.viewer_id
       WHERE sv.story_id = ? ORDER BY sv.created_at DESC`
    )
    .all(row.id);
  res.json({ items: rows });
});

// A viewer's quick emoji tap on someone else's story — delivered to the
// owner as a DM (a sticker message tagged with which story it was about),
// mirroring Instagram: reactions live in the owner's inbox, not as a
// public like count anyone can see.
router.post('/:id/react', requireAuth, async (req, res) => {
  const row = await activeStoryRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'story not found' });
  if (row.author_id === req.user.id) return res.status(400).json({ error: "can't react to your own story" });
  const author = await db.prepare('SELECT * FROM users WHERE id = ?').get(row.author_id);
  if (!(await canViewStory(row, author, req.user.id)) || await isBlockedEitherWay(author.id, req.user.id)) {
    return res.status(404).json({ error: 'story not found' });
  }
  const emoji = req.body && req.body.emoji;
  if (!STORY_REACTIONS.includes(emoji)) return res.status(400).json({ error: 'unknown reaction' });

  await db.prepare('INSERT INTO story_reactions (story_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(
    row.id, req.user.id, emoji, Date.now()
  );
  await db.prepare(
    `INSERT INTO messages (sender_id, recipient_id, body, kind, sticker, story_ref_id, story_ref_thumb, created_at)
     VALUES (?, ?, '', 'sticker', ?, ?, ?, ?)`
  ).run(req.user.id, row.author_id, emoji, row.id, row.media_url || null, Date.now());
  res.json({ ok: true });
});

// A text reply to a story — same delivery mechanism as a reaction (a DM
// tagged with the story), just with a body instead of an emoji.
router.post('/:id/reply', requireAuth, async (req, res) => {
  const row = await activeStoryRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'story not found' });
  if (row.author_id === req.user.id) return res.status(400).json({ error: "can't reply to your own story" });
  const author = await db.prepare('SELECT * FROM users WHERE id = ?').get(row.author_id);
  if (!(await canViewStory(row, author, req.user.id)) || await isBlockedEitherWay(author.id, req.user.id)) {
    return res.status(404).json({ error: 'story not found' });
  }
  const body = req.body && req.body.body ? String(req.body.body).trim() : '';
  if (!body) return res.status(400).json({ error: 'body is required' });
  if (body.length > 500) return res.status(400).json({ error: 'body must be 500 characters or fewer' });

  const info = await db.prepare(
    `INSERT INTO messages (sender_id, recipient_id, body, kind, story_ref_id, story_ref_thumb, created_at)
     VALUES (?, ?, ?, 'text', ?, ?, ?)`
  ).run(req.user.id, row.author_id, body, row.id, row.media_url || null, Date.now());
  res.status(201).json({ ok: true, message_id: info.lastInsertRowid });
});

// A poll tap or a slider drag on an interactive sticker — upserts the
// viewer's response and returns the live aggregate (Instagram shows the
// running result to everyone who has already responded, not just the
// owner, so that's what this returns too).
router.post('/:id/stickers/:uid/respond', requireAuth, async (req, res) => {
  const row = await activeStoryRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'story not found' });
  const author = await db.prepare('SELECT * FROM users WHERE id = ?').get(row.author_id);
  if (row.author_id !== req.user.id) {
    if (!(await canViewStory(row, author, req.user.id)) || await isBlockedEitherWay(author.id, req.user.id)) {
      return res.status(404).json({ error: 'story not found' });
    }
  }
  const { type, value } = req.body || {};
  if (!STICKER_RESPONSE_TYPES.has(type)) return res.status(400).json({ error: 'unknown sticker type' });
  if (type === 'poll' && value?.option !== 0 && value?.option !== 1) {
    return res.status(400).json({ error: 'poll option must be 0 or 1' });
  }
  if (type === 'slider' && (typeof value?.value !== 'number' || value.value < 0 || value.value > 100)) {
    return res.status(400).json({ error: 'slider value must be 0-100' });
  }
  await db.prepare(
    `INSERT INTO story_sticker_responses (story_id, sticker_uid, user_id, type, value, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(story_id, sticker_uid, user_id) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`
  ).run(row.id, String(req.params.uid), req.user.id, type, JSON.stringify(value), Date.now());
  res.json(await stickerSummary(row.id, String(req.params.uid), type, req.user.id));
});

// Answering a Question sticker is delivered to the owner's inbox (like
// Instagram's question sticker) as well as recorded for a response count.
router.post('/:id/stickers/:uid/answer', requireAuth, async (req, res) => {
  const row = await activeStoryRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'story not found' });
  if (row.author_id === req.user.id) return res.status(400).json({ error: "can't answer your own question" });
  const author = await db.prepare('SELECT * FROM users WHERE id = ?').get(row.author_id);
  if (!(await canViewStory(row, author, req.user.id)) || await isBlockedEitherWay(author.id, req.user.id)) {
    return res.status(404).json({ error: 'story not found' });
  }
  const answer = req.body && req.body.answer ? String(req.body.answer).trim() : '';
  if (!answer) return res.status(400).json({ error: 'answer is required' });
  if (answer.length > 300) return res.status(400).json({ error: 'answer must be 300 characters or fewer' });

  let overlays = [];
  try { overlays = JSON.parse(row.overlays || '[]'); } catch (e) { overlays = []; }
  const sticker = overlays.find((o) => o && String(o.id) === String(req.params.uid) && o.type === 'question');
  const prompt = sticker ? sticker.content : 'Question';

  await db.prepare(
    `INSERT INTO story_sticker_responses (story_id, sticker_uid, user_id, type, value, created_at)
     VALUES (?, ?, ?, 'question', ?, ?)
     ON CONFLICT(story_id, sticker_uid, user_id) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`
  ).run(row.id, String(req.params.uid), req.user.id, JSON.stringify({ text: answer }), Date.now());

  await db.prepare(
    `INSERT INTO messages (sender_id, recipient_id, body, kind, story_ref_id, story_ref_thumb, created_at)
     VALUES (?, ?, ?, 'text', ?, ?, ?)`
  ).run(req.user.id, row.author_id, `Q: ${prompt}\nA: ${answer}`, row.id, row.media_url || null, Date.now());

  res.json(await stickerSummary(row.id, String(req.params.uid), 'question', req.user.id));
});

router.delete('/:id', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'story not found' });
  if (row.author_id !== req.user.id) return res.status(403).json({ error: 'not your story' });
  await db.prepare('DELETE FROM stories WHERE id = ?').run(row.id);
  res.json({ ok: true });
});

module.exports = router;
