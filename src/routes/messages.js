const express = require('express');
const { isSafeUrl, checkOptionalUrl } = require('../urlSafety');
const db = require('../db');
const { requireAuth } = require('../auth');
const { isBlockedEitherWay } = require('../blocks');
const { isRestricted } = require('../restricts');
const { mutualFollow } = require('./users');
const realtime = require('../realtime');

const router = express.Router();

// A big, varied sticker pack — plain Unicode emoji rendered large, not
// anyone's licensed/branded sticker art, so there's no external service or
// API key involved and nothing here belongs to another app.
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
];

// Per-chat color themes (bubble colors + background wash) — CSS-only,
// applied client-side via a data-theme attribute. This list is the
// server-side allowlist so a PATCH can't stash arbitrary strings.
const CHAT_THEMES = [
  'supernova', 'blackhole', 'aurora', 'solarflare', 'deepspace',
  'martian', 'lunar', 'galaxyswirl', 'ionstorm', 'cosmicdust', 'voidmono',
];
// Human-readable labels for the system message when someone changes the
// theme (must mirror the labels in public/app.js's own CHAT_THEMES list).
const CHAT_THEME_LABELS = {
  supernova: 'Supernova', blackhole: 'Blackhole', aurora: 'Aurora', solarflare: 'Solar Flare',
  deepspace: 'Deep Space', martian: 'Martian Dust', lunar: 'Lunar Silver', galaxyswirl: 'Galaxy Swirl',
  ionstorm: 'Ion Storm', cosmicdust: 'Cosmic Dust', voidmono: 'Void Mono',
};

async function userByUsername(username) {
  return await db.prepare('SELECT * FROM users WHERE username = ?').get(username);
}

// Chat theme is shared between both people in a conversation (Instagram-
// style) — one canonical row per pair in conversation_themes, keyed by
// the lower/higher user id so it doesn't matter which side reads or
// writes it.
function themePairKey(id1, id2) {
  return id1 < id2 ? { a: id1, b: id2 } : { a: id2, b: id1 };
}
async function getSharedTheme(id1, id2) {
  const { a, b } = themePairKey(id1, id2);
  const row = await db.prepare('SELECT theme FROM conversation_themes WHERE user_a_id = ? AND user_b_id = ?').get(a, b);
  return row ? row.theme : null;
}
async function setSharedTheme(id1, id2, theme, updatedBy) {
  const { a, b } = themePairKey(id1, id2);
  await db.prepare(
    `INSERT INTO conversation_themes (user_a_id, user_b_id, theme, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_a_id, user_b_id) DO UPDATE SET theme = excluded.theme, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  ).run(a, b, theme, updatedBy, Date.now());
}

async function reactionsFor(messageId) {
  return await db.prepare('SELECT user_id, emoji FROM message_reactions WHERE message_id = ?').all(messageId);
}

function previewFor(kind, body, sticker, unsent, viewOnce, storyRefId, documentName, contactUsername) {
  if (unsent) return 'This message was unsent.';
  if (storyRefId && kind === 'sticker') return `Reacted ${sticker || '✨'} to a story`;
  if (storyRefId) return `Replied to a story: ${body}`;
  if (kind === 'image') return viewOnce ? '📷 View once photo' : body ? `📷 ${body}` : '📷 Photo';
  if (kind === 'gif') return body ? `GIF: ${body}` : 'GIF';
  if (kind === 'sticker') return `${sticker || '✨'} Sticker`;
  if (kind === 'document') return `📄 ${documentName || 'Document'}`;
  if (kind === 'contact') return `👤 Contact: ${contactUsername || ''}`;
  return body;
}

async function replyPreviewFor(row) {
  if (!row.reply_to_id) return null;
  const original = await db.prepare('SELECT * FROM messages WHERE id = ?').get(row.reply_to_id);
  if (!original) return null;
  return {
    id: original.id,
    sender_id: original.sender_id,
    preview: previewFor(original.kind, original.body, original.sticker, original.unsent, original.view_once, original.story_ref_id, original.document_name, original.contact_username),
  };
}

async function serializeMessage(row, viewerId) {
  const reactions = await reactionsFor(row.id);
  const grouped = {};
  reactions.forEach((r) => {
    if (!grouped[r.emoji]) grouped[r.emoji] = { emoji: r.emoji, count: 0, user_ids: [] };
    grouped[r.emoji].count += 1;
    grouped[r.emoji].user_ids.push(r.user_id);
  });
  const mine = reactions.find((r) => r.user_id === viewerId);
  const isViewOnce = !!row.view_once;
  const isRecipient = row.recipient_id === viewerId;
  // View-once photos never travel through the normal thread fetch for
  // the recipient — they have to hit the dedicated open endpoint below,
  // which is the only place the real image_url is ever handed back to
  // them, and only once. The sender can keep seeing their own sent photo.
  let imageUrl = row.unsent ? null : row.image_url;
  if (isViewOnce && isRecipient) imageUrl = null;
  return {
    id: row.id,
    sender_id: row.sender_id,
    recipient_id: row.recipient_id,
    kind: row.kind || 'text',
    body: row.unsent ? null : row.body,
    image_url: imageUrl,
    sticker: row.unsent ? null : row.sticker,
    unsent: !!row.unsent,
    edited: !!row.edited_at,
    pinned: !!row.pinned,
    read: !!row.read,
    read_at: row.read_at || null,
    reply_to: await replyPreviewFor(row),
    reactions: Object.values(grouped),
    my_reaction: mine ? mine.emoji : null,
    view_once: isViewOnce,
    view_once_opened: !!row.view_once_opened,
    story_ref_id: row.story_ref_id || null,
    story_ref_thumb: row.story_ref_thumb || null,
    document_url: row.unsent ? null : (row.document_url || null),
    document_name: row.document_name || null,
    document_size: row.document_size || null,
    contact_username: row.unsent ? null : (row.contact_username || null),
    disappearing: !!row.disappearing,
    created_at: row.created_at,
  };
}

router.get('/stickers', requireAuth, (req, res) => res.json({ items: STICKERS }));
router.get('/themes', requireAuth, (req, res) => res.json({ items: CHAT_THEMES }));

// List conversations, pinned first then most recently active, each with
// last-message preview, unread count, presence, and this viewer's
// per-conversation settings (nickname/mute/pin/archive).
router.get('/conversations', requireAuth, async (req, res) => {
  const me = req.user.id;
  // "Show Activity Status" is reciprocal, like Instagram: if I've turned it
  // off, I don't get to see anyone else's either, no matter what they set.
  const myHidesStatus = !!(await db.prepare('SELECT hide_active_status FROM users WHERE id = ?').get(me)).hide_active_status;
  const rows = await db
    .prepare(
      `SELECT
         t.other_id,
         u.username, u.display_name, u.avatar_url, u.last_active_at, u.hide_active_status as other_hides_status,
         lm.kind as last_kind, lm.body as last_body, lm.sticker as last_sticker, lm.unsent as last_unsent, lm.view_once as last_view_once,
         lm.story_ref_id as last_story_ref_id, lm.document_name as last_document_name, lm.contact_username as last_contact_username,
         lm.created_at as last_at, lm.sender_id as last_sender_id,
         cs.nickname as nickname, ct.theme as theme, COALESCE(cs.muted,0) as muted, COALESCE(cs.pinned,0) as pinned, COALESCE(cs.archived,0) as archived,
         (SELECT COUNT(*) FROM messages um WHERE um.sender_id = t.other_id AND um.recipient_id = @me AND um.read = 0 AND um.deleted_for_recipient = 0) as unread_count
       FROM (
         SELECT DISTINCT CASE WHEN sender_id = @me THEN recipient_id ELSE sender_id END as other_id
         FROM messages
         WHERE (sender_id = @me OR recipient_id = @me)
           AND NOT (sender_id = @me AND deleted_for_sender = 1)
           AND NOT (recipient_id = @me AND deleted_for_recipient = 1)
       ) t
       JOIN users u ON u.id = t.other_id
       LEFT JOIN conversation_settings cs ON cs.user_id = @me AND cs.other_id = t.other_id
       LEFT JOIN conversation_themes ct ON ct.user_a_id = MIN(@me, t.other_id) AND ct.user_b_id = MAX(@me, t.other_id)
       JOIN messages lm ON lm.id = (
         SELECT m2.id FROM messages m2
         WHERE ((m2.sender_id = @me AND m2.recipient_id = t.other_id) OR (m2.sender_id = t.other_id AND m2.recipient_id = @me))
           AND NOT (m2.sender_id = @me AND m2.deleted_for_sender = 1)
           AND NOT (m2.recipient_id = @me AND m2.deleted_for_recipient = 1)
         ORDER BY m2.created_at DESC LIMIT 1
       )
       ORDER BY COALESCE(cs.pinned,0) DESC, lm.created_at DESC`
    )
    .all({ me });

  const activityVisible = await Promise.all(rows.map((r) => mutualFollow(me, r.other_id)));
  // If the other person restricted me (Instagram-style -- see
  // src/restricts.js), their activity status is hidden from me here too,
  // on top of the reciprocal Show Activity Status rule above. This is
  // one-directional: me restricting them doesn't hide MY status from
  // myself, obviously, and doesn't affect what I see of theirs either.
  const otherRestrictsMe = await Promise.all(rows.map((r) => isRestricted(r.other_id, me)));

  res.json({
    items: rows.map((r, i) => ({
      username: r.username,
      display_name: r.nickname || r.display_name,
      real_display_name: r.display_name,
      nickname: r.nickname || null,
      theme: r.theme || null,
      avatar_url: r.avatar_url,
      last_active_at: (myHidesStatus || r.other_hides_status || !activityVisible[i] || otherRestrictsMe[i]) ? null : (r.last_active_at || null),
      last_preview: previewFor(r.last_kind, r.last_body, r.last_sticker, r.last_unsent, r.last_view_once, r.last_story_ref_id, r.last_document_name, r.last_contact_username),
      last_at: r.last_at,
      last_from_me: r.last_sender_id === me,
      unread_count: r.unread_count,
      muted: !!r.muted,
      pinned: !!r.pinned,
      archived: !!r.archived,
    })),
  });
});

router.get('/unread-count', requireAuth, async (req, res) => {
  const row = await db
    .prepare('SELECT COUNT(*) c FROM messages WHERE recipient_id = ? AND read = 0 AND deleted_for_recipient = 0')
    .get(req.user.id);
  res.json({ unread_count: row.c });
});

// Full thread with one other user. Marks their messages to us as read.
router.get('/with/:username', requireAuth, async (req, res) => {
  const other = await userByUsername(req.params.username);
  if (!other) return res.status(404).json({ error: 'user not found' });
  const me = req.user.id;

  const rows = await db
    .prepare(
      `SELECT * FROM messages
       WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))
         AND NOT (sender_id = ? AND deleted_for_sender = 1)
         AND NOT (recipient_id = ? AND deleted_for_recipient = 1)
       ORDER BY created_at ASC`
    )
    .all(me, other.id, other.id, me, me, me);

  const readAt = Date.now();
  const readUpdate = await db.prepare('UPDATE messages SET read = 1, read_at = ? WHERE sender_id = ? AND recipient_id = ? AND read = 0').run(
    readAt,
    other.id,
    me
  );
  if (readUpdate && readUpdate.changes) {
    realtime.emitToUser(other.id, 'message:read', { by: me, readAt });
  }

  // Disappearing messages: once the recipient has actually loaded the
  // thread (this request), any disappearing message sent to them erases
  // for both sides — it's already included in the `rows` above, fetched
  // before this delete, so this one response is the last time either side
  // sees it.
  await db.prepare(
    'UPDATE messages SET deleted_for_sender = 1, deleted_for_recipient = 1 WHERE sender_id = ? AND recipient_id = ? AND disappearing = 1'
  ).run(other.id, me);

  const settings = await db.prepare('SELECT * FROM conversation_settings WHERE user_id = ? AND other_id = ?').get(me, other.id);
  const sharedTheme = await getSharedTheme(me, other.id);

  const iBlockedThem = !!await db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(me, other.id);
  const theyBlockedMe = !!await db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(other.id, me);

  // If THEY restricted ME (Instagram-style, one-directional -- see
  // src/restricts.js), their activity status and read receipts on my
  // messages are hidden from me below. Me restricting them has no effect
  // here -- it only changes what's hidden from THEM, not what I see.
  const otherRestrictsMe = await isRestricted(other.id, me);

  // Reciprocal, like Instagram's "Show Activity Status": hidden if either
  // side has turned it off. On top of that -- for a public account just as
  // much as a private one -- last-seen/active status only shows once both
  // sides actually follow each other; being able to message someone (or,
  // for a public account, view their profile) isn't enough on its own.
  const myHidesStatus = !!(await db.prepare('SELECT hide_active_status FROM users WHERE id = ?').get(me)).hide_active_status;
  const showActivity = !myHidesStatus && !other.hide_active_status && !otherRestrictsMe && await mutualFollow(me, other.id);

  const items = await Promise.all(rows.map((r) => serializeMessage(r, me)));
  if (otherRestrictsMe) {
    // Don't let a restricted sender (me, here) see that the restricter
    // (other) has read what I sent them -- the read state itself still
    // gets written to the DB above as normal (their unread count etc.
    // depends on it), this only affects what MY copy of the thread shows.
    items.forEach((item) => {
      if (item.sender_id === me) {
        item.read = false;
        item.read_at = null;
      }
    });
  }

  res.json({
    other: {
      id: other.id,
      username: other.username,
      display_name: other.display_name,
      avatar_url: other.avatar_url,
      last_active_at: showActivity ? (other.last_active_at || null) : null,
    },
    i_blocked_them: iBlockedThem,
    they_blocked_me: theyBlockedMe,
    blocked: iBlockedThem || theyBlockedMe,
    settings: {
      nickname: settings ? settings.nickname : null,
      theme: sharedTheme,
      muted: !!(settings && settings.muted),
      pinned: !!(settings && settings.pinned),
      archived: !!(settings && settings.archived),
      disappearing: !!(settings && settings.disappearing),
    },
    items,
  });
});

router.post('/with/:username', requireAuth, async (req, res) => {
  const other = await userByUsername(req.params.username);
  if (!other) return res.status(404).json({ error: 'user not found' });
  if (other.id === req.user.id) return res.status(400).json({ error: "can't message yourself" });
  if (await isBlockedEitherWay(other.id, req.user.id)) return res.status(403).json({ error: "you can't message this user" });

  const { body, reply_to_id, image_url, gif_url, sticker, view_once, document_url, document_name, document_size, contact_username } = req.body || {};
  const kind = ['text', 'image', 'gif', 'sticker', 'document', 'contact'].includes(req.body && req.body.kind) ? req.body.kind : 'text';

  // messages.body is NOT NULL from the original schema — use '' rather than
  // null for kinds that don't need text, so existing databases don't need
  // a column migration.
  let finalBody = '';
  let finalImage = null;
  let finalSticker = null;
  let finalDocUrl = null;
  let finalDocName = null;
  let finalDocSize = null;
  let finalContactUsername = null;

  if (kind === 'text') {
    if (!body || !body.trim()) return res.status(400).json({ error: 'body is required' });
    if (body.length > 1000) return res.status(400).json({ error: 'body must be 1000 chars or fewer' });
    finalBody = body.trim();
  } else if (kind === 'image') {
    if (!image_url) return res.status(400).json({ error: 'image_url is required' });
    if (!isSafeUrl(image_url)) return res.status(400).json({ error: 'invalid image URL' });
    finalImage = image_url;
    finalBody = body && body.trim() ? body.trim().slice(0, 1000) : '';
  } else if (kind === 'gif') {
    // Stored in the same image_url column as a photo message -- a GIF is
    // just a URL to visual media, same as a photo, so there's no reason
    // for a separate column/kind of storage, only a separate `kind` label
    // for how the frontend renders and previews it.
    if (!gif_url) return res.status(400).json({ error: 'gif_url is required' });
    if (!isSafeUrl(gif_url)) return res.status(400).json({ error: 'invalid GIF URL' });
    finalImage = gif_url;
    finalBody = body && body.trim() ? body.trim().slice(0, 1000) : '';
  } else if (kind === 'sticker') {
    // (view_once only applies to image messages — handled below at insert time)
    if (!STICKERS.includes(sticker)) return res.status(400).json({ error: 'unknown sticker' });
    finalSticker = sticker;
  } else if (kind === 'document') {
    if (!document_url) return res.status(400).json({ error: 'document_url is required' });
    if (!isSafeUrl(document_url)) return res.status(400).json({ error: 'invalid document URL' });
    finalDocUrl = document_url;
    finalDocName = (document_name || 'File').toString().slice(0, 200);
    finalDocSize = Number(document_size) || null;
  } else if (kind === 'contact') {
    const contactUser = await userByUsername(contact_username);
    if (!contactUser) return res.status(400).json({ error: 'unknown user' });
    if (await isBlockedEitherWay(contactUser.id, req.user.id)) return res.status(400).json({ error: "can't share this contact" });
    finalContactUsername = contactUser.username;
  }

  let replyTo = null;
  if (reply_to_id) {
    const orig = await db.prepare('SELECT * FROM messages WHERE id = ?').get(reply_to_id);
    if (
      orig &&
      ((orig.sender_id === req.user.id && orig.recipient_id === other.id) ||
        (orig.sender_id === other.id && orig.recipient_id === req.user.id))
    ) {
      replyTo = orig.id;
    }
  }

  const finalViewOnce = kind === 'image' && !!view_once ? 1 : 0;

  // Carries forward whatever this conversation's "disappearing messages"
  // setting is right now, so a toggle only affects messages sent after it
  // was turned on/off — not the whole history.
  const convSettings = await db.prepare('SELECT disappearing FROM conversation_settings WHERE user_id = ? AND other_id = ?').get(req.user.id, other.id);
  const finalDisappearing = convSettings && convSettings.disappearing ? 1 : 0;

  const info = await db
    .prepare(
      `INSERT INTO messages (sender_id, recipient_id, body, kind, image_url, sticker, reply_to_id, view_once, document_url, document_name, document_size, contact_username, disappearing, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.user.id, other.id, finalBody, kind, finalImage, finalSticker, replyTo, finalViewOnce,
      finalDocUrl, finalDocName, finalDocSize, finalContactUsername, finalDisappearing, Date.now()
    );

  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').get(info.lastInsertRowid);
  const forSender = await serializeMessage(row, req.user.id);
  realtime.emitToUser(other.id, 'message:new', await serializeMessage(row, other.id));
  realtime.emitToUser(req.user.id, 'message:new', forSender);
  res.status(201).json(forSender);
});

// View-once photos: the recipient calls this to reveal the real image_url
// exactly once. This is the ONLY endpoint that ever hands it back to them —
// the normal thread fetch always nulls it out for a view-once photo (see
// serializeMessage) — and once opened, view_once_opened is permanent, so a
// repeat call (refresh, re-open, whatever) always 410s instead of leaking
// the photo again.
router.post('/:id/view-once/open', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'message not found' });
  if (row.recipient_id !== req.user.id) return res.status(403).json({ error: 'not your message' });
  if (row.kind !== 'image' || !row.view_once) return res.status(400).json({ error: 'not a view-once photo' });
  if (row.view_once_opened) return res.status(410).json({ error: 'this photo has already been viewed' });
  await db.prepare('UPDATE messages SET view_once_opened = 1 WHERE id = ?').run(row.id);
  res.json({ image_url: row.image_url });
});

// Delete an entire conversation for the caller only (mirrors IG/WhatsApp
// "delete chat"): bulk-applies the same per-message deleted_for_sender/
// deleted_for_recipient flags used by the single-message "delete for me",
// so it needs no new schema, and the conversation naturally reappears in
// /conversations (for the caller) the moment the other person sends a new
// message, because that creates a fresh, non-deleted row.
router.delete('/with/:username', requireAuth, async (req, res) => {
  const other = await userByUsername(req.params.username);
  if (!other) return res.status(404).json({ error: 'user not found' });
  const me = req.user.id;

  await db.prepare('UPDATE messages SET deleted_for_sender = 1 WHERE sender_id = ? AND recipient_id = ?').run(me, other.id);
  await db.prepare('UPDATE messages SET deleted_for_recipient = 1 WHERE sender_id = ? AND recipient_id = ?').run(other.id, me);

  res.json({ ok: true });
});

router.patch('/:id', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'message not found' });
  if (row.sender_id !== req.user.id) return res.status(403).json({ error: 'not your message' });
  if (row.unsent) return res.status(400).json({ error: 'message was unsent' });
  if (row.kind !== 'text') return res.status(400).json({ error: 'only text messages can be edited' });

  const { body } = req.body || {};
  if (!body || !body.trim()) return res.status(400).json({ error: 'body is required' });
  if (body.length > 1000) return res.status(400).json({ error: 'body must be 1000 chars or fewer' });

  await db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?').run(body.trim(), Date.now(), row.id);
  const updated = await db.prepare('SELECT * FROM messages WHERE id = ?').get(row.id);
  res.json(await serializeMessage(updated, req.user.id));
});

// DELETE /:id?scope=me|everyone — "me" hides it only for the caller,
// "everyone" (sender only) unsends it for both sides.
router.delete('/:id', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'message not found' });
  const me = req.user.id;
  if (row.sender_id !== me && row.recipient_id !== me) return res.status(403).json({ error: 'not your conversation' });

  const scope = req.query.scope === 'everyone' ? 'everyone' : 'me';
  if (scope === 'everyone') {
    if (row.sender_id !== me) return res.status(403).json({ error: 'only the sender can unsend for everyone' });
    await db.prepare("UPDATE messages SET unsent = 1, body = '', image_url = NULL, sticker = NULL WHERE id = ?").run(row.id);
  } else if (row.sender_id === me) {
    await db.prepare('UPDATE messages SET deleted_for_sender = 1 WHERE id = ?').run(row.id);
  } else {
    await db.prepare('UPDATE messages SET deleted_for_recipient = 1 WHERE id = ?').run(row.id);
  }

  const updated = await db.prepare('SELECT * FROM messages WHERE id = ?').get(row.id);
  res.json(await serializeMessage(updated, me));
});

// Toggle a reaction: same emoji again removes it, a different emoji swaps it
// (one reaction per user per message, like Instagram/Messenger).
router.post('/:id/react', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'message not found' });
  const me = req.user.id;
  if (row.sender_id !== me && row.recipient_id !== me) return res.status(403).json({ error: 'not your conversation' });

  const { emoji } = req.body || {};
  if (!emoji || typeof emoji !== 'string' || emoji.length > 8) return res.status(400).json({ error: 'emoji is required' });

  const existing = await db.prepare('SELECT * FROM message_reactions WHERE message_id = ? AND user_id = ?').get(row.id, me);
  if (existing && existing.emoji === emoji) {
    await db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?').run(row.id, me);
  } else if (existing) {
    await db.prepare('UPDATE message_reactions SET emoji = ?, created_at = ? WHERE message_id = ? AND user_id = ?').run(
      emoji,
      Date.now(),
      row.id,
      me
    );
  } else {
    await db.prepare('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(
      row.id,
      me,
      emoji,
      Date.now()
    );
  }

  const updated = await db.prepare('SELECT * FROM messages WHERE id = ?').get(row.id);
  res.json(await serializeMessage(updated, me));
});

router.post('/:id/pin', requireAuth, async (req, res) => {
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'message not found' });
  const me = req.user.id;
  if (row.sender_id !== me && row.recipient_id !== me) return res.status(403).json({ error: 'not your conversation' });

  await db.prepare('UPDATE messages SET pinned = ? WHERE id = ?').run(row.pinned ? 0 : 1, row.id);
  const updated = await db.prepare('SELECT * FROM messages WHERE id = ?').get(row.id);
  res.json(await serializeMessage(updated, me));
});

router.post('/typing/:username', requireAuth, async (req, res) => {
  const other = await userByUsername(req.params.username);
  if (!other) return res.status(404).json({ error: 'user not found' });
  await db.prepare(
    `INSERT INTO typing_status (user_id, other_id, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id, other_id) DO UPDATE SET updated_at = excluded.updated_at`
  ).run(req.user.id, other.id, Date.now());
  res.json({ ok: true });
});

router.get('/typing/:username', requireAuth, async (req, res) => {
  const other = await userByUsername(req.params.username);
  if (!other) return res.status(404).json({ error: 'user not found' });
  // Same restriction as activity status/read receipts above: if THEY
  // restricted ME, I don't get to see their typing indicator either.
  if (await isRestricted(other.id, req.user.id)) return res.json({ typing: false });
  const row = await db
    .prepare('SELECT updated_at FROM typing_status WHERE user_id = ? AND other_id = ?')
    .get(other.id, req.user.id);
  const typing = !!row && Date.now() - row.updated_at < 4000;
  res.json({ typing });
});

router.patch('/settings/:username', requireAuth, async (req, res) => {
  const other = await userByUsername(req.params.username);
  if (!other) return res.status(404).json({ error: 'user not found' });
  const me = req.user.id;

  const current = await db.prepare('SELECT * FROM conversation_settings WHERE user_id = ? AND other_id = ?').get(me, other.id);
  const { nickname, muted, pinned, archived, theme, disappearing } = req.body || {};
  if (theme !== undefined && theme !== null && !CHAT_THEMES.includes(theme)) {
    return res.status(400).json({ error: 'unknown theme' });
  }
  const next = {
    nickname:
      nickname !== undefined ? (nickname ? String(nickname).trim().slice(0, 40) || null : null) : current ? current.nickname : null,
    muted: muted !== undefined ? (muted ? 1 : 0) : current ? current.muted : 0,
    pinned: pinned !== undefined ? (pinned ? 1 : 0) : current ? current.pinned : 0,
    archived: archived !== undefined ? (archived ? 1 : 0) : current ? current.archived : 0,
    disappearing: disappearing !== undefined ? (disappearing ? 1 : 0) : current ? current.disappearing : 0,
  };

  await db.prepare(
    `INSERT INTO conversation_settings (user_id, other_id, nickname, muted, pinned, archived, disappearing)
     VALUES (@me, @other, @nickname, @muted, @pinned, @archived, @disappearing)
     ON CONFLICT(user_id, other_id) DO UPDATE SET
       nickname = excluded.nickname, muted = excluded.muted, pinned = excluded.pinned, archived = excluded.archived, disappearing = excluded.disappearing`
  ).run({ me, other: other.id, ...next });

  // Chat theme is shared between both people in the conversation, Instagram-
  // style: either side can change it, both see the same one, and a change
  // drops a real system message both sides see (not a private, per-viewer
  // pill) — same treatment as disappearing messages below. A nickname stays
  // private to whoever set it, same as real Instagram.
  let nextTheme = await getSharedTheme(me, other.id);
  if (theme !== undefined) {
    const prevTheme = nextTheme;
    nextTheme = theme || null;
    if (nextTheme !== prevTheme) {
      await setSharedTheme(me, other.id, nextTheme, me);
      const me_ = await db.prepare('SELECT display_name FROM users WHERE id = ?').get(me);
      const label = nextTheme ? CHAT_THEME_LABELS[nextTheme] || nextTheme : 'Default';
      const body = `${me_.display_name} changed the chat theme to ${label}.`;
      await db.prepare(
        `INSERT INTO messages (sender_id, recipient_id, body, kind, disappearing, created_at)
         VALUES (?, ?, ?, 'system', 0, ?)`
      ).run(me, other.id, body, Date.now());
    }
  }

  // Disappearing messages is the other per-viewer-toggled setting that has
  // a real effect on the other person (it controls whether *my* outgoing
  // messages vanish once they've seen them), so it also gets a real system
  // message both sides see in the thread, Instagram-style. disappearing=0
  // on the system message itself so it's never swept up by the
  // disappearing-message cleanup.
  const prevDisappearing = current ? !!current.disappearing : false;
  if (disappearing !== undefined && !!next.disappearing !== prevDisappearing) {
    const me_ = await db.prepare('SELECT display_name FROM users WHERE id = ?').get(me);
    const body = next.disappearing
      ? `${me_.display_name} turned on disappearing messages. New messages will disappear after being seen.`
      : `${me_.display_name} turned off disappearing messages.`;
    await db.prepare(
      `INSERT INTO messages (sender_id, recipient_id, body, kind, disappearing, created_at)
       VALUES (?, ?, ?, 'system', 0, ?)`
    ).run(me, other.id, body, Date.now());
  }

  res.json({
    username: other.username,
    nickname: next.nickname,
    theme: nextTheme,
    muted: !!next.muted,
    pinned: !!next.pinned,
    archived: !!next.archived,
    disappearing: !!next.disappearing,
  });
});

// Screenshot notice, Instagram-style — "X took a screenshot" as a real
// shared system message. IMPORTANT CAVEAT (see the client-side listener
// that calls this): a web page has no reliable, unblockable way to detect
// a screenshot the way a native mobile app can (iOS/Android give apps an
// actual OS notification for this; a browser tab is never told). This
// endpoint just records the one signal a web page *can* sometimes see —
// the Print Screen key — so it catches a screenshot taken that way on
// Windows/Linux and misses everything else (Mac shortcuts, phone power+
// volume combos, any screenshot/recording tool, or PrintScreen with OS-
// level clipboard interception before the page sees the keystroke).
router.post('/screenshot/:username', requireAuth, async (req, res) => {
  const other = await userByUsername(req.params.username);
  if (!other) return res.status(404).json({ error: 'user not found' });
  if (await isBlockedEitherWay(other.id, req.user.id)) return res.status(403).json({ error: "you can't message this user" });
  const me = req.user.id;
  const me_ = await db.prepare('SELECT display_name FROM users WHERE id = ?').get(me);
  await db.prepare(
    `INSERT INTO messages (sender_id, recipient_id, body, kind, disappearing, created_at)
     VALUES (?, ?, ?, 'system', 0, ?)`
  ).run(me, other.id, `${me_.display_name} took a screenshot of the chat.`, Date.now());
  res.json({ ok: true });
});

module.exports = router;
