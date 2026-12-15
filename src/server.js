require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const http = require('http');

const db = require('./db');
const realtime = require('./realtime');
const { JWT_SECRET } = require('./auth');
const authRoutes = require('./routes/auth');
const postRoutes = require('./routes/posts');
const userRoutes = require('./routes/users');
const uploadRoutes = require('./routes/uploads');
const notificationRoutes = require('./routes/notifications');
const messageRoutes = require('./routes/messages');
const storyRoutes = require('./routes/stories');
const highlightRoutes = require('./routes/highlights');
const musicRoutes = require('./routes/music');
const gifRoutes = require('./routes/gifs');
const phoneRoutes = require('./routes/phone');

const app = express();
app.use(cors());
app.use(express.json());

// Never let the browser guess a file's type (an uploaded .txt must not be
// treated as HTML), and make non-media uploads download instead of
// opening inside our domain.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use('/uploads', (req, res, next) => {
  if (!/\.(png|jpe?g|gif|webp|mp4|webm|mov|mp3|m4a|wav|ogg)$/i.test(req.path)) {
    res.setHeader('Content-Disposition', 'attachment');
  }
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/users', userRoutes);
app.use('/api/uploads', uploadRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/stories', storyRoutes);
app.use('/api/highlights', highlightRoutes);
app.use('/api/music', musicRoutes);
app.use('/api/gifs', gifRoutes);
app.use('/api/phone', phoneRoutes);

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not found' });
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Catches malformed JSON bodies (express.json() throws synchronously) and
// anything forwarded via next(err) from an asyncHandler-wrapped route, so
// a broken request always gets a real JSON response instead of hanging or
// crashing the process. Must be defined last, with 4 args, for Express to
// treat it as error-handling middleware.
app.use((err, req, res, next) => {
  console.error('Unhandled request error:', err);
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'malformed request body' });
  }
  res.status(500).json({ error: 'something went wrong on the server' });
});

// A crash anywhere outside a request handler (a stray throw, a rejected
// promise nobody awaited) used to be able to take the whole process down
// silently, leaving every open tab stuck forever with no way to recover
// short of a manual restart. Log it loudly instead of letting Node's
// default behavior kill the server.
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception (server kept running):', err);
});
process.on('unhandledRejection', (err) => {
  console.error('Unhandled promise rejection (server kept running):', err);
});

const PORT = process.env.PORT || 3000;

// Express's own app.listen() creates this same http.Server under the
// hood -- pulling it out explicitly is the only change needed so
// Socket.IO can attach to the exact same server/port rather than needing
// a second one (which Render, or any single-port host, won't expose).
const server = http.createServer(app);
realtime.init(server, { jwtSecret: JWT_SECRET });

// The database schema/migrations now run against Turso (a network call),
// so they're async — the old synchronous better-sqlite3 setup ran this the
// instant `require('./db')` happened, before anything else could touch it.
// Now the server has to explicitly wait for it to finish before accepting
// any requests, or the very first request could race a table that isn't
// created yet.
async function start() {
  await db.init();
  server.listen(PORT, () => {
    console.log(`Social app running on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
