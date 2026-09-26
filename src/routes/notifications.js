const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();

router.get('/', requireAuth, async (req, res) => {
  const rows = await db
    .prepare(
      `SELECT n.id, n.type, n.post_id, n.request_id, n.read, n.created_at,
              u.id as actor_id, u.username as actor_username, u.display_name as actor_display_name, u.avatar_url as actor_avatar_url,
              p.body as post_body
       FROM notifications n
       JOIN users u ON u.id = n.actor_id
       LEFT JOIN posts p ON p.id = n.post_id
       WHERE n.recipient_id = ?
       ORDER BY n.created_at DESC
       LIMIT 50`
    )
    .all(req.user.id);

  const unread_count = (await db
    .prepare('SELECT COUNT(*) c FROM notifications WHERE recipient_id = ? AND read = 0')
    .get(req.user.id)).c;

  res.json({
    unread_count,
    items: rows.map((r) => ({
      id: r.id,
      type: r.type,
      read: !!r.read,
      created_at: r.created_at,
      post_id: r.post_id,
      request_id: r.request_id,
      post_preview: r.post_body ? r.post_body.slice(0, 60) : null,
      actor: { id: r.actor_id, username: r.actor_username, display_name: r.actor_display_name, avatar_url: r.actor_avatar_url },
    })),
  });
});

router.post('/read-all', requireAuth, async (req, res) => {
  await db.prepare('UPDATE notifications SET read = 1 WHERE recipient_id = ?').run(req.user.id);
  res.json({ ok: true });
});

module.exports = router;
