const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');
const { canViewPrivateContent } = require('./users');

const router = express.Router();

function serializeStoryForHighlight(row) {
  return {
    id: row.id,
    media_url: row.media_url,
    text_content: row.text_content,
    bg_color: row.bg_color,
    created_at: row.created_at,
  };
}

async function getHighlightDetail(id) {
  const h = await db.prepare('SELECT * FROM highlights WHERE id = ?').get(id);
  if (!h) return null;
  const stories = await db
    .prepare(
      `SELECT s.* FROM highlight_stories hs JOIN stories s ON s.id = hs.story_id
       WHERE hs.highlight_id = ? ORDER BY hs.sort_order ASC`
    )
    .all(id);
  return {
    id: h.id,
    owner_id: h.owner_id,
    title: h.title,
    cover_url: h.cover_url,
    created_at: h.created_at,
    stories: stories.map(serializeStoryForHighlight),
  };
}

// Create a highlight out of your own stories — expired or not, which is
// the whole point: a highlight is how a story outlives its 24h window.
router.post('/', requireAuth, async (req, res) => {
  const { title, story_ids } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ error: 'title is required' });
  const ids = Array.isArray(story_ids) ? story_ids.filter((x) => Number.isInteger(x)) : [];
  if (ids.length === 0) return res.status(400).json({ error: 'pick at least one story' });

  const placeholders = ids.map(() => '?').join(',');
  const owned = await db.prepare(`SELECT * FROM stories WHERE id IN (${placeholders}) AND author_id = ?`).all(...ids, req.user.id);
  if (owned.length === 0) return res.status(400).json({ error: "those stories aren't yours" });

  const now = Date.now();
  // Prefer a photo story for the cover thumbnail — a text-only story
  // makes a poor highlight cover — falling back to whichever was picked
  // first only if none of the selected stories have a photo.
  const coverStory = owned.find((s) => s.media_url) || owned[0];
  const info = await db
    .prepare('INSERT INTO highlights (owner_id, title, cover_url, sort_order, created_at) VALUES (?, ?, ?, 0, ?)')
    .run(req.user.id, title.trim().slice(0, 40), coverStory.media_url || null, now);

  const insertLink = db.prepare('INSERT INTO highlight_stories (highlight_id, story_id, sort_order) VALUES (?, ?, ?)');
  await Promise.all(owned.map((s, i) => insertLink.run(info.lastInsertRowid, s.id, i)));

  res.status(201).json(await getHighlightDetail(info.lastInsertRowid));
});

router.get('/:id', requireAuth, async (req, res) => {
  const h = await db.prepare('SELECT * FROM highlights WHERE id = ?').get(req.params.id);
  if (!h) return res.status(404).json({ error: 'highlight not found' });
  const owner = await db.prepare('SELECT * FROM users WHERE id = ?').get(h.owner_id);
  if (!owner || !canViewPrivateContent(owner, req.user.id)) return res.status(404).json({ error: 'highlight not found' });
  res.json(await getHighlightDetail(h.id));
});

router.patch('/:id', requireAuth, async (req, res) => {
  const h = await db.prepare('SELECT * FROM highlights WHERE id = ?').get(req.params.id);
  if (!h) return res.status(404).json({ error: 'highlight not found' });
  if (h.owner_id !== req.user.id) return res.status(403).json({ error: 'not your highlight' });

  const { title, story_ids, cover_url } = req.body || {};
  if (title !== undefined) {
    if (!title.trim()) return res.status(400).json({ error: 'title cannot be empty' });
    await db.prepare('UPDATE highlights SET title = ? WHERE id = ?').run(title.trim().slice(0, 40), h.id);
  }
  if (Array.isArray(story_ids)) {
    const ids = story_ids.filter((x) => Number.isInteger(x));
    const placeholders = ids.map(() => '?').join(',');
    const owned = ids.length
      ? await db.prepare(`SELECT * FROM stories WHERE id IN (${placeholders}) AND author_id = ?`).all(...ids, req.user.id)
      : [];
    if (owned.length === 0) return res.status(400).json({ error: 'pick at least one of your own stories' });
    await db.prepare('DELETE FROM highlight_stories WHERE highlight_id = ?').run(h.id);
    const insertLink = db.prepare('INSERT INTO highlight_stories (highlight_id, story_id, sort_order) VALUES (?, ?, ?)');
    await Promise.all(owned.map((s, i) => insertLink.run(h.id, s.id, i)));
    if (!cover_url) {
      const coverStory = owned.find((s) => s.media_url) || owned[0];
      await db.prepare('UPDATE highlights SET cover_url = ? WHERE id = ?').run(coverStory.media_url || null, h.id);
    }
  }
  if (cover_url) await db.prepare('UPDATE highlights SET cover_url = ? WHERE id = ?').run(cover_url, h.id);

  res.json(await getHighlightDetail(h.id));
});

router.delete('/:id', requireAuth, async (req, res) => {
  const h = await db.prepare('SELECT * FROM highlights WHERE id = ?').get(req.params.id);
  if (!h) return res.status(404).json({ error: 'highlight not found' });
  if (h.owner_id !== req.user.id) return res.status(403).json({ error: 'not your highlight' });
  await db.prepare('DELETE FROM highlights WHERE id = ?').run(h.id);
  res.json({ ok: true });
});

module.exports = router;
