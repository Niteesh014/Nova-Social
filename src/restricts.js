const db = require('./db');

// Instagram-style Restrict: one-directional and silent, unlike blocking
// (src/blocks.js) which is mutual and obvious to both sides. If A
// restricts B, B is never told and can still see A's profile, follow
// them, and message them completely normally -- nothing disappears for
// B the way it does when blocked. What actually changes, all on A's
// side of the relationship:
//   - B's comments on A's posts are auto-hidden from everyone except B
//     and A themselves (src/routes/posts.js).
//   - A's active-status, read receipts and typing indicator are hidden
//     from B in DMs (src/routes/messages.js) -- B can still message A,
//     they just can't tell whether A has seen it.
async function isRestricted(restricterId, restrictedId) {
  return !!await db
    .prepare('SELECT 1 FROM restricts WHERE restricter_id = ? AND restricted_id = ?')
    .get(restricterId, restrictedId);
}

module.exports = { isRestricted };
