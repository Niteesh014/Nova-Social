const db = require('./db');

// Blocking is mutual: if A blocks B, neither can see the other's content,
// message each other, or follow each other — matching how Instagram/
// Twitter blocks behave, rather than a one-directional mute.
async function isBlockedEitherWay(idA, idB) {
  return !!await db
    .prepare(
      'SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)'
    )
    .get(idA, idB, idB, idA);
}

module.exports = { isBlockedEitherWay };
