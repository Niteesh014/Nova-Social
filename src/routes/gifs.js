const express = require('express');
const { requireAuth } = require('../auth');
const { asyncHandler } = require('../asyncHandler');

const router = express.Router();

// GIF search/trending, proxied through GIPHY so the API key never reaches
// the browser. Without a key set, both routes reply { configured: false }
// instead of erroring -- same "honestly say it isn't set up yet" pattern
// used elsewhere in this app -- so the picker can show a clear "GIFs
// aren't set up yet" message rather than a silently empty/broken grid.
// Get a free key at https://developers.giphy.com and set GIPHY_API_KEY.
const GIPHY_API_KEY = process.env.GIPHY_API_KEY || '';
const GIPHY_BASE = 'https://api.giphy.com/v1/gifs';

// GIPHY's raw response carries a dozen renditions per GIF (webp, mp4,
// looping variants, still frames...) -- way more than the picker needs.
// Trim each one down to a small preview (grid thumbnail) and a single
// "real" url (what actually gets sent in a message / posted / commented),
// so the frontend never has to pick through Giphy's own response shape.
function slimGif(gif) {
  const images = gif.images || {};
  const preview = images.fixed_height_small || images.fixed_width_small || images.fixed_height || {};
  const full = images.fixed_height || images.original || preview;
  return {
    id: gif.id,
    title: (gif.title || '').slice(0, 200),
    preview_url: preview.url || full.url || '',
    url: full.url || '',
    width: Number(full.width) || null,
    height: Number(full.height) || null,
  };
}

function clampLimit(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), 1), 50);
}

async function giphyRequest(res, path, params) {
  const url = new URL(`${GIPHY_BASE}/${path}`);
  url.searchParams.set('api_key', GIPHY_API_KEY);
  // pg-13 is a reasonable default for a general-audience app -- not as
  // restrictive as "g" (which excludes a lot of harmless reaction GIFs)
  // but keeps out GIPHY's most explicit rating tiers.
  url.searchParams.set('rating', 'pg-13');
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

  let r;
  try {
    r = await fetch(url.toString());
  } catch (err) {
    return res.status(502).json({ error: 'GIF service is unavailable right now' });
  }
  if (!r.ok) return res.status(502).json({ error: 'GIF service is unavailable right now' });
  const data = await r.json();
  res.json({ configured: true, items: (data.data || []).map(slimGif) });
}

router.get('/trending', requireAuth, asyncHandler(async (req, res) => {
  if (!GIPHY_API_KEY) return res.json({ configured: false, items: [] });
  const limit = clampLimit(req.query.limit, 24);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  await giphyRequest(res, 'trending', { limit, offset });
}));

router.get('/search', requireAuth, asyncHandler(async (req, res) => {
  if (!GIPHY_API_KEY) return res.json({ configured: false, items: [] });
  const q = (req.query.q || '').toString().trim().slice(0, 100);
  if (!q) return res.json({ configured: true, items: [] });
  const limit = clampLimit(req.query.limit, 24);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  await giphyRequest(res, 'search', { q, limit, offset });
}));

module.exports = router;
