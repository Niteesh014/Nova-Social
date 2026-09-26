const db = require('./db');
const realtime = require('./realtime');

const PREF_COLUMN = {
  like: 'notif_likes',
  comment_like: 'notif_likes',
  comment: 'notif_comments',
  follow: 'notif_follows',
  follow_request: 'notif_follows',
  mention: 'notif_mentions',
  story_mention: 'notif_mentions',
};

// Create a notification, skipping self-notifications (e.g. liking your own
// post), notifications the recipient has turned off in Settings for this
// type, notifications from someone the recipient has blocked, and anything
// the recipient has muted (globally, by type, or for a time window) via
// the granular mute controls.
async function notify({ recipientId, actorId, type, postId = null, requestId = null }) {
  if (recipientId === actorId) return;

  const blocked = await db
    .prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
    .get(recipientId, actorId);
  if (blocked) return;

  const prefColumn = PREF_COLUMN[type];
  const recipient = await db
    .prepare('SELECT notif_muted_until, notif_muted_types' + (prefColumn ? `, ${prefColumn} as enabled` : '') + ' FROM users WHERE id = ?')
    .get(recipientId);
  if (recipient) {
    if (prefColumn && recipient.enabled === 0) return;
    if (recipient.notif_muted_until && recipient.notif_muted_until > Date.now()) {
      let mutedTypes = [];
      try { mutedTypes = JSON.parse(recipient.notif_muted_types || '[]'); } catch (e) { mutedTypes = []; }
      // An empty muted-types list means "everything" is muted; a non-empty
      // list means only those specific types are muted.
      if (mutedTypes.length === 0 || mutedTypes.includes(type)) return;
    }
  }

  await db.prepare(
    'INSERT INTO notifications (recipient_id, actor_id, type, post_id, request_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(recipientId, actorId, type, postId, requestId, Date.now());

  const unread = (await db.prepare('SELECT COUNT(*) c FROM notifications WHERE recipient_id = ? AND read = 0').get(recipientId)).c;
  realtime.emitToUser(recipientId, 'notification:new', { unread_count: unread });
}

module.exports = { notify };
