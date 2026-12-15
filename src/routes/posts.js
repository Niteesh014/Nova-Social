const express = require('express');
const { isSafeUrl, checkOptionalUrl } = require('../urlSafety');
const db = require('../db');
const { requireAuth } = require('../auth');
const { scorePost } = require('../ranking');
const { notify } = require('../notifications');
const { extractMentionedUsers } = require('../mentions');
const { isBlockedEitherWay } = require('../blocks');
const { isRestricted } = require('../restricts');
const { getTrack } = require('../musicLibrary');
const realtime = require('../realtime');

const router = express.Router();

async function withCounts(post) {
  const like_count = (await db.prepare('SELECT COUNT(*) c FROM likes WHERE post_id = ?').get(post.id)).c;
  const comment_count = (await db.prepare('SELECT COUNT(*) c FROM comments WHERE post_id = ?').get(post.id)).c;
  return { ...post, like_count, comment_count };
}

async function serializePost(post, viewerId) {
  const authorRow = await db
    .prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?')
    .get(post.author_id);
  const followed_by_viewer = !!await db
    .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?')
    .get(viewerId, post.author_id);
  const author = { ...authorRow, followed_by_viewer };
  const liked_by_viewer = !!await db
    .prepare('SELECT 1 FROM likes WHERE user_id = ? AND post_id = ?')
    .get(viewerId, post.id);
  return {
    id: post.id,
    body: post.body,
    image_url: post.image_url,
    music_track: post.music_track_id ? getTrack(post.music_track_id) : null,
    music_start: post.music_start || 0,
    music_end: post.music_end != null ? post.music_end : null,
    created_at: post.created_at,
    author,
    like_count: post.like_count,
    comment_count: post.comment_count,
    liked_by_viewer,
  };
}

// Create a post
router.post('/', requireAuth, async (req, res) => {
  const { body, image_url, music_track_id, music_start, music_end } = req.body || {};
  if (!body || !body.trim()) return res.status(400).json({ error: 'body is required' });
  if (body.length > 500) return res.status(400).json({ error: 'body must be 500 chars or fewer' });
  if (!checkOptionalUrl(image_url)) return res.status(400).json({ error: 'invalid image URL' });
  const track = music_track_id ? getTrack(music_track_id) : null;
  if (music_track_id && !track) return res.status(400).json({ error: 'unknown track' });

  // Which part of the song plays, Instagram-style trim — same validation
  // as a story's music trim, clamped to the track's real length.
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

  const info = await db
    .prepare('INSERT INTO posts (author_id, body, image_url, music_track_id, music_start, music_end, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(req.user.id, body.trim(), image_url || null, music_track_id || null, musicStart, musicEnd, Date.now());

  const post = await withCounts(await db.prepare('SELECT * FROM posts WHERE id = ?').get(info.lastInsertRowid));

  const mentionedUsers = await extractMentionedUsers(body, req.user.id);
  await Promise.all(mentionedUsers.map((u) =>
    notify({ recipientId: u.id, actorId: req.user.id, type: 'mention', postId: post.id })
  ));

  res.status(201).json(await serializePost(post, req.user.id));
});

// Edit a post's caption — only its own author.
router.patch('/:id', requireAuth, async (req, res) => {
  const postId = Number(req.params.id);
  const { body } = req.body || {};
  if (!body || !body.trim()) return res.status(400).json({ error: 'body is required' });
  if (body.length > 500) return res.status(400).json({ error: 'body must be 500 chars or fewer' });
  const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) return res.status(404).json({ error: 'post not found' });
  if (post.author_id !== req.user.id) return res.status(403).json({ error: 'not your post' });

  await db.prepare('UPDATE posts SET body = ? WHERE id = ?').run(body.trim(), postId);
  const updated = await withCounts(await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId));
  res.json(await serializePost(updated, req.user.id));
});

// Delete a post — only its own author. Cascades (likes, comments,
// comment_likes, notifications referencing it) via the foreign keys in db.js.
router.delete('/:id', requireAuth, async (req, res) => {
  const postId = Number(req.params.id);
  const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) return res.status(404).json({ error: 'post not found' });
  if (post.author_id !== req.user.id) return res.status(403).json({ error: 'not your post' });

  await db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
  res.json({ deleted: true, id: postId });
});

// Feed: mode=chronological|smart (default smart)
router.get('/feed', requireAuth, async (req, res) => {
  const mode = req.query.mode === 'chronological' ? 'chronological' : 'smart';
  const viewerId = req.user.id;

  const following = new Set(
    (await db.prepare('SELECT followee_id FROM follows WHERE follower_id = ?').all(viewerId)).map((r) => r.followee_id)
  );

  // The feed excludes posts from anyone blocked in either direction, and
  // posts from private accounts the viewer doesn't follow (own posts are
  // always included either way).
  const blockedIds = new Set(
    (await db
      .prepare('SELECT blocker_id, blocked_id FROM blocks WHERE blocker_id = ? OR blocked_id = ?')
      .all(viewerId, viewerId))
      .map((r) => (r.blocker_id === viewerId ? r.blocked_id : r.blocker_id))
  );
  const privateAuthorIds = new Set(
    (await db.prepare('SELECT id FROM users WHERE is_private = 1').all()).map((r) => r.id)
  );

  const allPosts = await db
    .prepare('SELECT * FROM posts ORDER BY created_at DESC LIMIT 200')
    .all();
  const filteredPosts = allPosts.filter((p) => {
    if (p.author_id === viewerId) return true;
    if (blockedIds.has(p.author_id)) return false;
    if (privateAuthorIds.has(p.author_id) && !following.has(p.author_id)) return false;
    return true;
  });
  const rawPosts = await Promise.all(filteredPosts.map((p) => withCounts(p)));

  const enriched = await Promise.all(rawPosts.map(async (post) => {
    const isSelf = post.author_id === viewerId;
    const isFollowing = following.has(post.author_id);
    const authorReplyCountToViewer = (await db
      .prepare(
        `SELECT COUNT(*) c FROM comments c2
         JOIN posts p2 ON p2.id = c2.post_id
         WHERE c2.author_id = ? AND p2.author_id = ?`
      )
      .get(post.author_id, viewerId)).c;

    const { score, explain } = scorePost(post, {
      now: Date.now(),
      isSelf,
      isFollowing,
      authorReplyCountToViewer,
    });

    return { post: await serializePost(post, viewerId), score, explain };
  }));

  if (mode === 'chronological') {
    enriched.sort((a, b) => b.post.created_at - a.post.created_at);
  } else {
    enriched.sort((a, b) => b.score - a.score);
  }

  res.json({ mode, items: enriched });
});

// Like / unlike
router.post('/:id/like', requireAuth, async (req, res) => {
  const postId = Number(req.params.id);
  const post = await db.prepare('SELECT id, author_id FROM posts WHERE id = ?').get(postId);
  if (!post) return res.status(404).json({ error: 'post not found' });
  if (await isBlockedEitherWay(post.author_id, req.user.id)) return res.status(404).json({ error: 'post not found' });

  const existing = await db.prepare('SELECT 1 FROM likes WHERE user_id = ? AND post_id = ?').get(req.user.id, postId);
  if (existing) {
    await db.prepare('DELETE FROM likes WHERE user_id = ? AND post_id = ?').run(req.user.id, postId);
    const likeCount = (await db.prepare('SELECT COUNT(*) c FROM likes WHERE post_id = ?').get(postId)).c;
    realtime.broadcast('post:like', { postId, like_count: likeCount });
    return res.json({ liked: false });
  }
  await db.prepare('INSERT INTO likes (user_id, post_id, created_at) VALUES (?, ?, ?)').run(req.user.id, postId, Date.now());

  const fullPost = await db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId);
  await notify({ recipientId: fullPost.author_id, actorId: req.user.id, type: 'like', postId });

  const likeCount = (await db.prepare('SELECT COUNT(*) c FROM likes WHERE post_id = ?').get(postId)).c;
  realtime.broadcast('post:like', { postId, like_count: likeCount });
  res.json({ liked: true });
});

async function commentLikeCount(commentId) {
  return (await db.prepare('SELECT COUNT(*) c FROM comment_likes WHERE comment_id = ?').get(commentId)).c;
}
async function commentLikedByViewer(commentId, viewerId) {
  return !!await db.prepare('SELECT 1 FROM comment_likes WHERE user_id = ? AND comment_id = ?').get(viewerId, commentId);
}

// Comment (optionally a reply — reply_to_id — which only the post's own
// author is allowed to set, since replying-to-a-comment here is the post
// owner responding to someone who commented on their post, not a general
// threaded-reply feature).
router.post('/:id/comments', requireAuth, async (req, res) => {
  const postId = Number(req.params.id);
  const { body, reply_to_id, gif_url } = req.body || {};
  // A comment needs SOME content -- either typed text or a GIF (or both:
  // a GIF with a caption) -- but not neither.
  if ((!body || !body.trim()) && !gif_url) {
    return res.status(400).json({ error: 'body is required' });
  }
  if (!checkOptionalUrl(gif_url)) return res.status(400).json({ error: 'invalid GIF URL' });
  const post = await db.prepare('SELECT id, author_id FROM posts WHERE id = ?').get(postId);
  if (!post) return res.status(404).json({ error: 'post not found' });
  if (await isBlockedEitherWay(post.author_id, req.user.id)) return res.status(404).json({ error: 'post not found' });

  let replyTo = null;
  if (reply_to_id) {
    if (req.user.id !== post.author_id) {
      return res.status(403).json({ error: 'Only the post owner can reply to comments.' });
    }
    replyTo = await db.prepare('SELECT id FROM comments WHERE id = ? AND post_id = ?').get(Number(reply_to_id), postId);
    if (!replyTo) return res.status(400).json({ error: 'comment not found' });
  }

  const hidden = await isRestricted(post.author_id, req.user.id) ? 1 : 0;
  const finalGifUrl = typeof gif_url === 'string' && gif_url.trim() ? gif_url.trim() : null;
  const finalBody = body && body.trim() ? body.trim() : '';
  const info = await db
    .prepare('INSERT INTO comments (post_id, author_id, body, reply_to_id, hidden, gif_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(postId, req.user.id, finalBody, replyTo ? replyTo.id : null, hidden, finalGifUrl, Date.now());

  const fullPost = await db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId);
  await notify({ recipientId: fullPost.author_id, actorId: req.user.id, type: 'comment', postId });

  // The post author already got a 'comment' notification above — don't
  // also mention-ping them if they happen to be @mentioned in it too.
  const mentionedUsers = await extractMentionedUsers(body, req.user.id);
  await Promise.all(
    mentionedUsers
      .filter((u) => u.id !== fullPost.author_id)
      .map((u) => notify({ recipientId: u.id, actorId: req.user.id, type: 'mention', postId }))
  );

  const author = await db.prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?').get(req.user.id);
  const commentPayload = {
    id: info.lastInsertRowid,
    post_id: postId,
    body: finalBody,
    gif_url: finalGifUrl,
    reply_to_id: replyTo ? replyTo.id : null,
    edited_at: null,
    hidden: !!hidden,
    like_count: 0,
    liked_by_viewer: false,
    author,
    created_at: Date.now(),
  };
  // hidden === a restricted commenter's comment, only ever visible to the
  // post's own author (see the /:id/comments GET route) -- broadcasting it
  // to everyone would leak it to people it was never meant to be shown to,
  // so that one case goes straight to the author's own socket instead.
  const commentCount = (await db.prepare('SELECT COUNT(*) c FROM comments WHERE post_id = ?').get(postId)).c;
  if (hidden) {
    realtime.emitToUser(fullPost.author_id, 'post:comment', { ...commentPayload, comment_count: commentCount });
  } else {
    realtime.broadcast('post:comment', { ...commentPayload, comment_count: commentCount });
  }
  res.status(201).json(commentPayload);
});

router.get('/:id/comments', requireAuth, async (req, res) => {
  const postId = Number(req.params.id);
  const viewerId = req.user.id;
  const post = await db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId);
  if (!post) return res.status(404).json({ error: 'post not found' });
  const rows = await db
    .prepare(
      `SELECT c.id, c.body, c.created_at, c.edited_at, c.reply_to_id, c.hidden, c.gif_url, u.id as author_id, u.username, u.display_name, u.avatar_url
       FROM comments c JOIN users u ON u.id = c.author_id
       WHERE c.post_id = ? ORDER BY c.created_at ASC`
    )
    .all(postId);
  // A restricted commenter's comment (c.hidden) is only ever shown to the
  // commenter themselves and the post owner -- everyone else's feed of
  // this thread just never includes it, same as Instagram's Restrict.
  const visibleRows = rows.filter((r) => !r.hidden || r.author_id === viewerId || post.author_id === viewerId);
  res.json(
    await Promise.all(visibleRows.map(async (r) => ({
      id: r.id,
      body: r.body,
      gif_url: r.gif_url || null,
      created_at: r.created_at,
      edited_at: r.edited_at || null,
      reply_to_id: r.reply_to_id || null,
      hidden: !!r.hidden,
      like_count: await commentLikeCount(r.id),
      liked_by_viewer: await commentLikedByViewer(r.id, viewerId),
      author: { id: r.author_id, username: r.username, display_name: r.display_name, avatar_url: r.avatar_url },
    })))
  );
});

// Edit a comment — only its own author.
router.patch('/comments/:commentId', requireAuth, async (req, res) => {
  const commentId = Number(req.params.commentId);
  const { body } = req.body || {};
  if (!body || !body.trim()) return res.status(400).json({ error: 'body is required' });
  const comment = await db.prepare('SELECT * FROM comments WHERE id = ?').get(commentId);
  if (!comment) return res.status(404).json({ error: 'comment not found' });
  if (comment.author_id !== req.user.id) return res.status(403).json({ error: 'not your comment' });

  const edited_at = Date.now();
  await db.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').run(body.trim(), edited_at, commentId);
  res.json({ id: commentId, body: body.trim(), edited_at });
});

// Delete a comment — only its own author. Any replies the post owner made
// to this specific comment are deleted along with it (reply_to_id isn't a
// real foreign key, so those would otherwise dangle), and comment_likes on
// it cascade via the foreign key in db.js.
router.delete('/comments/:commentId', requireAuth, async (req, res) => {
  const commentId = Number(req.params.commentId);
  const comment = await db.prepare('SELECT * FROM comments WHERE id = ?').get(commentId);
  if (!comment) return res.status(404).json({ error: 'comment not found' });
  if (comment.author_id !== req.user.id) return res.status(403).json({ error: 'not your comment' });

  await db.prepare('DELETE FROM comments WHERE reply_to_id = ?').run(commentId);
  await db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
  res.json({ deleted: true, id: commentId });
});

// Like / unlike a comment.
router.post('/comments/:commentId/like', requireAuth, async (req, res) => {
  const commentId = Number(req.params.commentId);
  const comment = await db.prepare('SELECT id, post_id, author_id FROM comments WHERE id = ?').get(commentId);
  if (!comment) return res.status(404).json({ error: 'comment not found' });
  const post = await db.prepare('SELECT author_id FROM posts WHERE id = ?').get(comment.post_id);
  if (post && await isBlockedEitherWay(post.author_id, req.user.id)) return res.status(404).json({ error: 'comment not found' });

  const existing = await commentLikedByViewer(commentId, req.user.id);
  if (existing) {
    await db.prepare('DELETE FROM comment_likes WHERE user_id = ? AND comment_id = ?').run(req.user.id, commentId);
  } else {
    await db.prepare('INSERT INTO comment_likes (user_id, comment_id, created_at) VALUES (?, ?, ?)').run(req.user.id, commentId, Date.now());
    if (comment.author_id !== req.user.id) {
      await notify({ recipientId: comment.author_id, actorId: req.user.id, type: 'comment_like', postId: comment.post_id });
    }
  }
  res.json({ like_count: await commentLikeCount(commentId), liked_by_viewer: !existing });
});

module.exports = router;
module.exports.withCounts = withCounts;
module.exports.serializePost = serializePost;
