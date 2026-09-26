// Central WebSocket hub. Everything that used to be a client-side poll
// (message threads, typing, notifications, comment/like counts) now pushes
// through here instead, so the UI updates the instant something happens
// rather than up to ~poll-interval seconds later.
//
// Two delivery shapes are used, on purpose:
//  - Private data (a new DM, a typing ping, a new notification) is emitted
//    only into the recipient's own room (`user:<id>`) -- never broadcast.
//  - Public post activity (a like, a new comment) is visible to anyone who
//    can already see the post via the normal REST routes, so it's emitted
//    to every connected socket; the client decides whether it's looking at
//    that post right now and updates it in place if so, same as it would
//    on a manual refresh.
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const db = require('./db');

let io = null;
// userId -> Set<socket.id> -- a user can have several tabs/devices open at
// once, so "is this user online" and "send to this user" both need to
// account for more than one live socket per account.
const userSockets = new Map();

function init(httpServer, { jwtSecret }) {
  io = new Server(httpServer, {
    // Same-origin in production (the client is served by this same
    // Express app), but the socket.io client can also be pointed at this
    // server from a different origin during local development, so this
    // stays permissive the same way the REST API's cors() already is.
    cors: { origin: '*' },
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth && socket.handshake.auth.token;
      if (!token) return next(new Error('unauthorized'));
      const payload = jwt.verify(token, jwtSecret);
      const user = await db.prepare('SELECT id, username FROM users WHERE id = ?').get(payload.id);
      if (!user) return next(new Error('unauthorized'));
      socket.userId = user.id;
      next();
    } catch (e) {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const uid = socket.userId;
    if (!userSockets.has(uid)) userSockets.set(uid, new Set());
    userSockets.get(uid).add(socket.id);
    socket.join(`user:${uid}`);

    // Typing is relayed socket-to-room rather than round-tripping through
    // an HTTP endpoint + poll (the old /messages/typing/:username GET/POST
    // pair) -- the sender tells us who they're typing to, we forward a
    // lightweight ping straight to that person's room.
    socket.on('typing', (payload) => {
      const otherId = payload && Number(payload.otherId);
      if (!otherId) return;
      emitToUser(otherId, 'typing', { fromUserId: uid });
    });

    socket.on('disconnect', () => {
      const set = userSockets.get(uid);
      if (!set) return;
      set.delete(socket.id);
      if (set.size === 0) userSockets.delete(uid);
    });
  });
}

function emitToUser(userId, event, payload) {
  if (!io) return;
  io.to(`user:${userId}`).emit(event, payload);
}

// Public post activity -- see the file-level comment above for why this
// broadcasts instead of targeting a room.
function broadcast(event, payload) {
  if (!io) return;
  io.emit(event, payload);
}

function isUserOnline(userId) {
  return userSockets.has(userId);
}

module.exports = { init, emitToUser, broadcast, isUserOnline };
