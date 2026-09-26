const { createClient } = require('@libsql/client');
const path = require('path');

// In production this points at your Turso cloud database (TURSO_DATABASE_URL
// looks like libsql://your-db-name.turso.io, with TURSO_AUTH_TOKEN alongside
// it). With neither set, it falls back to a local file so the app still runs
// with zero setup (e.g. quick local testing) — same schema, just on disk
// instead of in the cloud.
const url = process.env.TURSO_DATABASE_URL || `file:${path.join(__dirname, '..', 'data.local.db')}`;
const authToken = process.env.TURSO_AUTH_TOKEN || undefined;

const client = createClient({ url, authToken });

// better-sqlite3 (what this file used to wrap) is fully synchronous:
// db.prepare(sql).get(...args) / .all(...args) / .run(...args) all return
// immediately. Turso/libSQL talks to a remote database over the network, so
// every call is necessarily a Promise now. This wrapper keeps the exact same
// call shape (`db.prepare(sql).get(a, b)`) so every route file only needed
// "await" added in front of each call, not a rewrite of how it talks to the
// database.
function toArgs(params) {
  // Callers pass positional args three ways: spread positional values
  // (db.prepare(sql).get(a, b, c)), a single array of positional values, or
  // — for a couple of queries with named placeholders like @me — a single
  // plain object (db.prepare(sql).all({ me })). libSQL's `args` field
  // accepts either a flat array (positional) or an object (named), so this
  // just needs to unwrap whichever single-argument form was used.
  if (params.length === 1 && Array.isArray(params[0])) return params[0];
  if (params.length === 1 && params[0] !== null && typeof params[0] === 'object') return params[0];
  return params;
}

function normalizeRow(row) {
  if (!row) return row;
  const out = {};
  for (const key of Object.keys(row)) {
    const val = row[key];
    // libSQL returns INTEGER columns as JS BigInt when they don't fit safely
    // in a Number, and sometimes always as BigInt depending on column type
    // affinity. The app (and JSON.stringify/res.json) expects plain numbers
    // everywhere, same as better-sqlite3 gave it, so convert back.
    out[key] = typeof val === 'bigint' ? Number(val) : val;
  }
  return out;
}

function prepare(sql) {
  return {
    async get(...params) {
      const rs = await client.execute({ sql, args: toArgs(params) });
      return rs.rows.length ? normalizeRow(rs.rows[0]) : undefined;
    },
    async all(...params) {
      const rs = await client.execute({ sql, args: toArgs(params) });
      return rs.rows.map(normalizeRow);
    },
    async run(...params) {
      const rs = await client.execute({ sql, args: toArgs(params) });
      return {
        lastInsertRowid: rs.lastInsertRowid === undefined || rs.lastInsertRowid === null
          ? undefined
          : Number(rs.lastInsertRowid),
        changes: rs.rowsAffected,
      };
    },
  };
}

async function exec(sql) {
  // better-sqlite3's db.exec() runs a string that can hold several
  // semicolon-separated statements; libSQL's execute() wants one statement
  // at a time, so split on ";" the same simple way schema blocks in this
  // file are written (no semicolons inside string literals in the schema).
  const statements = sql
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const statement of statements) {
    await client.execute(statement);
  }
}

async function ensureColumn(table, column, ddl) {
  const rs = await client.execute(`PRAGMA table_info(${table})`);
  const cols = rs.rows.map((c) => c.name);
  if (!cols.includes(column)) {
    await client.execute(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

// Runs the full schema + every backward-compatible migration, in order, once
// at startup. Safe to run every time the app boots (CREATE TABLE IF NOT
// EXISTS / ensureColumn's own existence check make it idempotent), same as
// the old synchronous version did on every `require('./db')`.
async function init() {
  await exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  bio TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  image_url TEXT,
  ai_assisted INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS likes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS follows (
  follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  read INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  read INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages (sender_id, recipient_id, created_at);

CREATE TABLE IF NOT EXISTS message_reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(message_id, user_id)
);

CREATE TABLE IF NOT EXISTS conversation_settings (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nickname TEXT,
  muted INTEGER DEFAULT 0,
  pinned INTEGER DEFAULT 0,
  archived INTEGER DEFAULT 0,
  PRIMARY KEY (user_id, other_id)
);

CREATE TABLE IF NOT EXISTS conversation_themes (
  user_a_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT,
  updated_by INTEGER,
  updated_at INTEGER,
  PRIMARY KEY (user_a_id, user_b_id)
);

CREATE TABLE IF NOT EXISTS typing_status (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, other_id)
);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

-- Instagram-style Restrict: one-directional and silent (unlike blocks.
-- above, which are mutual and visible). See src/restricts.js for what it
-- actually changes.
CREATE TABLE IF NOT EXISTS restricts (
  restricter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restricted_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (restricter_id, restricted_id)
);

CREATE TABLE IF NOT EXISTS follow_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  UNIQUE(requester_id, target_id)
);

CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_url TEXT,
  text_content TEXT,
  bg_color TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS story_views (
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (story_id, viewer_id)
);

CREATE TABLE IF NOT EXISTS highlights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  cover_url TEXT,
  sort_order INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS highlight_stories (
  highlight_id INTEGER NOT NULL REFERENCES highlights(id) ON DELETE CASCADE,
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  sort_order INTEGER DEFAULT 0,
  PRIMARY KEY (highlight_id, story_id)
);
`);

  await ensureColumn('users', 'avatar_url', 'avatar_url TEXT');
  await ensureColumn('users', 'last_active_at', 'last_active_at INTEGER');

  await ensureColumn('messages', 'reply_to_id', 'reply_to_id INTEGER');
  await ensureColumn('messages', 'edited_at', 'edited_at INTEGER');
  await ensureColumn('messages', 'deleted_for_sender', 'deleted_for_sender INTEGER DEFAULT 0');
  await ensureColumn('messages', 'deleted_for_recipient', 'deleted_for_recipient INTEGER DEFAULT 0');
  await ensureColumn('messages', 'unsent', 'unsent INTEGER DEFAULT 0');
  await ensureColumn('messages', 'pinned', 'pinned INTEGER DEFAULT 0');
  await ensureColumn('messages', 'image_url', 'image_url TEXT');
  await ensureColumn('messages', 'sticker', 'sticker TEXT');
  await ensureColumn('messages', 'kind', "kind TEXT DEFAULT 'text'");
  await ensureColumn('conversation_settings', 'theme', 'theme TEXT');

  await client.execute({
    sql: `INSERT OR IGNORE INTO conversation_themes (user_a_id, user_b_id, theme, updated_by, updated_at)
  SELECT MIN(user_id, other_id), MAX(user_id, other_id), theme, user_id, ?
  FROM conversation_settings
  WHERE theme IS NOT NULL
  GROUP BY MIN(user_id, other_id), MAX(user_id, other_id)`,
    args: [Date.now()],
  });

  await ensureColumn('users', 'is_private', 'is_private INTEGER DEFAULT 0');
  await ensureColumn('users', 'notif_likes', 'notif_likes INTEGER DEFAULT 1');
  await ensureColumn('users', 'notif_comments', 'notif_comments INTEGER DEFAULT 1');
  await ensureColumn('users', 'notif_follows', 'notif_follows INTEGER DEFAULT 1');
  await ensureColumn('users', 'notif_mentions', 'notif_mentions INTEGER DEFAULT 1');
  await ensureColumn('users', 'music_track_id', 'music_track_id TEXT');
  await ensureColumn('messages', 'view_once', 'view_once INTEGER DEFAULT 0');
  await ensureColumn('messages', 'view_once_opened', 'view_once_opened INTEGER DEFAULT 0');

  await ensureColumn('notifications', 'request_id', 'request_id INTEGER');

  await ensureColumn('posts', 'music_track_id', 'music_track_id TEXT');
  await ensureColumn('stories', 'music_track_id', 'music_track_id TEXT');
  await ensureColumn('stories', 'overlays', 'overlays TEXT');

  await exec(`
CREATE TABLE IF NOT EXISTS story_reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_story_reactions_story ON story_reactions (story_id);
`);

  await ensureColumn('users', 'notif_muted_until', 'notif_muted_until INTEGER');
  await ensureColumn('users', 'notif_muted_types', 'notif_muted_types TEXT');

  await ensureColumn('users', 'theme', "theme TEXT DEFAULT 'dark'");

  await ensureColumn('messages', 'story_ref_id', 'story_ref_id INTEGER');
  await ensureColumn('messages', 'story_ref_thumb', 'story_ref_thumb TEXT');

  await ensureColumn('stories', 'media_type', "media_type TEXT DEFAULT 'image'");
  await ensureColumn('stories', 'close_friends_only', 'close_friends_only INTEGER DEFAULT 0');

  await ensureColumn('stories', 'duration_seconds', 'duration_seconds INTEGER DEFAULT 5');

  await ensureColumn('stories', 'music_x', 'music_x REAL DEFAULT 50');
  await ensureColumn('stories', 'music_y', 'music_y REAL DEFAULT 12');

  await ensureColumn('stories', 'music_start', 'music_start REAL DEFAULT 0');
  await ensureColumn('stories', 'music_end', 'music_end REAL');
  await ensureColumn('posts', 'music_start', 'music_start REAL DEFAULT 0');
  await ensureColumn('posts', 'music_end', 'music_end REAL');

  await exec(`
CREATE TABLE IF NOT EXISTS close_friends (
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, friend_id)
);

CREATE TABLE IF NOT EXISTS muted_stories (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, muted_user_id)
);

CREATE TABLE IF NOT EXISTS story_sticker_responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  sticker_uid TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(story_id, sticker_uid, user_id)
);
CREATE INDEX IF NOT EXISTS idx_story_sticker_responses ON story_sticker_responses (story_id, sticker_uid);
`);

  await ensureColumn('users', 'hide_active_status', 'hide_active_status INTEGER DEFAULT 0');

  await ensureColumn('messages', 'document_url', 'document_url TEXT');
  await ensureColumn('messages', 'document_name', 'document_name TEXT');
  await ensureColumn('messages', 'document_size', 'document_size INTEGER');
  await ensureColumn('messages', 'contact_username', 'contact_username TEXT');

  await ensureColumn('conversation_settings', 'disappearing', 'disappearing INTEGER DEFAULT 0');
  await ensureColumn('messages', 'disappearing', 'disappearing INTEGER DEFAULT 0');

  await ensureColumn('messages', 'read_at', 'read_at INTEGER');

  await ensureColumn('users', 'gender', 'gender TEXT');
  await ensureColumn('users', 'birth_date', 'birth_date TEXT');

  await ensureColumn('comments', 'reply_to_id', 'reply_to_id INTEGER');
  await ensureColumn('comments', 'edited_at', 'edited_at INTEGER');
  // A restricted commenter's comment auto-hides from everyone but the
  // post owner and the commenter themselves -- see src/restricts.js.
  await ensureColumn('comments', 'hidden', 'hidden INTEGER DEFAULT 0');
  // Lets a comment carry a GIF (GIPHY URL) alongside/instead of typed
  // text -- see src/routes/gifs.js and the comment route in posts.js.
  await ensureColumn('comments', 'gif_url', 'gif_url TEXT');

  await exec(`
CREATE TABLE IF NOT EXISTS comment_likes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, comment_id)
);
`);

  await ensureColumn('users', 'email', 'email TEXT');
  await client.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)');

  // For accounts created via "Sign in with Google" — stores Google's stable
  // per-user id (the token's `sub` claim) so a returning Google user is
  // matched back to their account. NULL for everyone who signed up with a
  // password, and SQLite/libSQL unique indexes allow any number of NULLs,
  // so this doesn't collide with normal accounts.
  await ensureColumn('users', 'google_id', 'google_id TEXT');
  await client.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id)');

  // Defaults to 1 (true) for every existing account, since a normal signup
  // always sets a real password. A "Sign in with Google" account is the
  // only case that starts at 0 -- it's created with a random, unusable
  // placeholder hash instead of a real password (see routes/auth.js). This
  // lets the frontend show "Set a password" instead of "Change password"
  // for those accounts, and lets the backend skip the current-password
  // check the first time one of them adds a real password.
  await ensureColumn('users', 'has_password', 'has_password INTEGER DEFAULT 1');

  // One-time backfill: the has_password column defaults new rows correctly
  // (0 for a fresh "Sign in with Google" account, 1 for everyone else) --
  // but any Google account created BEFORE this column existed got backfilled
  // to 1 by the ALTER TABLE itself, same as every other pre-existing row.
  // That's wrong for a Google-only account with no real password (it would
  // then be stuck forever unable to pass the "current password" check to
  // ever set one) -- so correct it once here for accounts that existed
  // before this fix shipped. The cutoff timestamp is fixed at the moment
  // this code was written, so it only ever touches old rows, never a
  // brand-new account created after this shipped (those are already
  // correct from the INSERT itself).
  //
  // This has to be guarded so it only ever RUNS once, not just "only ever
  // touches old rows" -- without the guard it re-runs on every single
  // server boot (every deploy/restart), and it was flipping has_password
  // back to 0 for anyone in that old-Google-account group even after they
  // used the Settings page to set a real password, since the query has no
  // way to tell "still on the placeholder hash" apart from "changed it
  // since". A migrations table with one row per backfill keeps it from
  // ever running a second time.
  await client.execute('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, ran_at INTEGER)');
  const alreadyRan = await client.execute({
    sql: 'SELECT 1 FROM _migrations WHERE name = ?',
    args: ['google_has_password_backfill'],
  });
  if (alreadyRan.rows.length === 0) {
    await client.execute(
      'UPDATE users SET has_password = 0 WHERE google_id IS NOT NULL AND has_password = 1 AND created_at < 1789999696000'
    );
    await client.execute({
      sql: 'INSERT INTO _migrations (name, ran_at) VALUES (?, ?)',
      args: ['google_has_password_backfill', Date.now()],
    });
  }

  // Cleanup, run every boot (not migration-guarded -- it's naturally
  // idempotent, there's nothing left to delete once it's caught up): the
  // /follow toggle route used to delete a withdrawn follow_requests row
  // without deleting the follow_request notification that pointed at it,
  // so the target kept seeing a dead Accept/Decline card in Signals that
  // 404'd ("request not found") the moment they tried to act on it. The
  // route is fixed to clean up after itself going forward; this clears
  // out the ones that were already orphaned before that fix shipped.
  await client.execute(
    `DELETE FROM notifications WHERE type = 'follow_request' AND request_id IS NOT NULL
     AND request_id NOT IN (SELECT id FROM follow_requests)`
  );

  await exec(`
CREATE TABLE IF NOT EXISTS signup_otps (
  email TEXT PRIMARY KEY,
  otp TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER DEFAULT 0,
  last_sent_at INTEGER NOT NULL
);
`);

  // Optional phone-number verification (Settings > Phone number) -- a
  // second, harder-to-fake way to prove "this account is really you", on
  // top of email. phone/phone_verified/phone_country_code are the
  // confirmed state; the pending_* columns hold a single in-flight
  // send-code attempt at a time per account, so a code survives a server
  // restart between "sent" and "entered" -- see src/routes/phone.js.
  await ensureColumn('users', 'phone', 'phone TEXT');
  await ensureColumn('users', 'phone_country_code', 'phone_country_code TEXT');
  await ensureColumn('users', 'phone_verified', 'phone_verified INTEGER DEFAULT 0');
  await ensureColumn('users', 'pending_phone', 'pending_phone TEXT');
  await ensureColumn('users', 'pending_phone_country_code', 'pending_phone_country_code TEXT');
  await ensureColumn('users', 'pending_phone_verification_id', 'pending_phone_verification_id TEXT');
  await ensureColumn('users', 'pending_phone_channel', 'pending_phone_channel TEXT');
  await ensureColumn('users', 'pending_phone_sent_at', 'pending_phone_sent_at INTEGER');
  await ensureColumn('users', 'pending_phone_expires_at', 'pending_phone_expires_at INTEGER');
}

module.exports = { prepare, exec, init };
