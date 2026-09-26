// One-time migration: copies everything out of your old local data.sqlite
// file into your new Turso cloud database, so signups/posts/messages you
// already made while testing on your Mac aren't lost when you switch over.
//
// Run this ONCE, on your Mac, from the project folder, after you've filled
// in TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in .env:
//
//   node scripts/migrate-to-turso.js
//
// Safe to run more than once — it uses INSERT OR IGNORE, so rows that were
// already copied over won't be duplicated.
//
// This needs the `better-sqlite3` package to read the old file — it's
// listed as a devDependency, so `npm install` already got it for you.

require('dotenv').config();
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { createClient } = require('@libsql/client');

const OLD_DB_PATH = path.join(__dirname, '..', 'data.sqlite');

if (!fs.existsSync(OLD_DB_PATH)) {
  console.log(`No old database found at ${OLD_DB_PATH} — nothing to migrate. If this is a brand new install, that's expected; just start the server normally.`);
  process.exit(0);
}

if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
  console.error('TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be set in .env before running this.');
  process.exit(1);
}

// Dependency order matters a little (users before things that reference
// users, etc.) even though SQLite/Turso don't strictly enforce it here —
// keeping it clean in case that ever changes.
const TABLES_IN_ORDER = [
  'users', 'posts', 'likes', 'comments', 'comment_likes', 'follows',
  'follow_requests', 'blocks', 'notifications', 'messages',
  'message_reactions', 'conversation_settings', 'conversation_themes',
  'typing_status', 'stories', 'story_views', 'story_reactions',
  'story_sticker_responses', 'highlights', 'highlight_stories',
  'close_friends', 'muted_stories', 'signup_otps',
];

async function main() {
  const oldDb = new Database(OLD_DB_PATH, { readonly: true });
  const client = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });

  // Make sure the new database actually has all the tables/columns first —
  // this project's own startup migration logic creates them, so run that
  // exact same code path here rather than duplicating the schema.
  const db = require('../src/db');
  await db.init();

  let totalRows = 0;
  for (const table of TABLES_IN_ORDER) {
    const exists = oldDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(table);
    if (!exists) continue;

    const rows = oldDb.prepare(`SELECT * FROM ${table}`).all();
    if (rows.length === 0) continue;

    const columns = Object.keys(rows[0]);
    const placeholders = columns.map(() => '?').join(', ');
    const sql = `INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`;

    for (const row of rows) {
      const args = columns.map((c) => row[c]);
      await client.execute({ sql, args });
    }
    console.log(`${table}: copied ${rows.length} row(s)`);
    totalRows += rows.length;
  }

  oldDb.close();
  console.log(`\nDone — ${totalRows} total row(s) copied into Turso.`);
  console.log('Your old data.sqlite file is untouched (this only reads from it) — safe to keep as a backup or delete once you\'ve confirmed everything shows up correctly.');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
