// Every media / document / avatar URL a client sends us ends up in other
// people's browsers (as an <img src>, a video, or a clickable link in chat).
// Without a check, someone could send `javascript:...` as a "document" and
// run code in the recipient's session when they click it. Only two shapes
// of URL are ever produced by this app — our own uploads (/uploads/...)
// and http(s) URLs (Cloudflare R2, GIPHY) — so accept exactly those.
const MAX_URL_LENGTH = 2048;

function isSafeUrl(value) {
  if (typeof value !== 'string') return false;
  const url = value.trim();
  if (!url || url.length > MAX_URL_LENGTH) return false;
  if (url.startsWith('/uploads/')) return !url.includes('..') && !/[\s"'<>\\]/.test(url);
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch (e) {
    return false;
  }
}

// null/undefined/'' mean "no URL" and are allowed; anything else must be safe.
function checkOptionalUrl(value) {
  return value === undefined || value === null || value === '' || isSafeUrl(value);
}

module.exports = { isSafeUrl, checkOptionalUrl };
