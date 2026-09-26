const express = require('express');
const { requireAuth } = require('../auth');
const { TRACKS, searchTracks } = require('../musicLibrary');

const router = express.Router();

// ?q= filters by title/artist/mood; omit it to get the full library. Kept
// as a single endpoint (the library is small enough to filter in-process)
// rather than a separate /search route, so the frontend can always hit the
// same place whether or not there's a query typed.
router.get('/tracks', requireAuth, (req, res) => {
  const items = req.query.q ? searchTracks(req.query.q) : TRACKS;
  res.json({ items });
});

module.exports = router;
