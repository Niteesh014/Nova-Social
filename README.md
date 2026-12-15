# Nova

A small, real, working social network — accounts, posts, likes, comments,
follows, all backed by an actual database. Built as a portfolio-grade
full-stack project, not a mockup.

## What makes it different from Instagram/Facebook/Twitter

Every mainstream platform ranks your feed with a black-box algorithm and
never explains why a post is on your screen. Nova does the opposite:

- **Transparent ranking.** Every post in "Smart" mode carries a visible
  "Why am I seeing this?" breakdown showing exactly which factors put it
  there (recency, engagement, or that you follow the author) and how much
  each one weighed in. See `src/ranking.js` — it's a small, readable
  scoring function, not a hidden model. It's also written so that a
  trained model (logistic regression over the same features) could
  replace the hand-tuned weights later without changing anything about
  how the explanation is shown — a natural next step for a data science
  portfolio piece.

## The Galaxy — your social graph, explorable

The single biggest thing that sets Nova apart: your network isn't a list,
it's a map. Hit **Galaxy** in the rail (or "View galaxy" on any profile)
and your follows and followers render as a real constellation — a
force-directed simulation (hand-rolled on Canvas 2D, no charting library)
where every account is a star, sized and colored by its cosmic rank, and
edges connect you to the people you follow, the people who follow you, and
mutuals (drawn brighter). It's fully interactive, not a static diagram:

- **Pan and zoom** to explore the map (mouse drag / wheel, or touch —
  built on the Pointer Events API so it works the same on a phone).
- **Hover** a star for a tooltip with their name, rank, and relation to
  the center (follower / following / mutual).
- **Click a star to recenter the whole galaxy on them**, jumping one hop
  out into their network — you can wander from your own galaxy into a
  friend's, then theirs, discovering how everyone connects.
- A **Home** button snaps back to your own galaxy at any point.

It's a genuinely different way to browse a social network — closer to
exploring a star chart than scrolling a follower list.

## Design: a space theme, with real features behind it

A proper three-column app shell (left icon rail, center feed, right
suggestions rail), a real icon set (inline SVG, no emoji), skeleton
loaders, and empty states with icons instead of blank text. All
hand-written CSS, no UI framework.

An animated starfield canvas and nebula glow drift behind the whole app,
with occasional shooting stars. There's also a one-click **light / dark
mode** toggle in the rail (persisted locally) with a full second color
palette — the starfield fades out in light mode in favor of a clean,
bright surface.

The theme isn't just paint — two things are functionally different
because of it:

- **Cosmic rank.** Every account has a rank — Stargazer → Comet → Star →
  Nova → Supernova — computed transparently from how many posts you've
  made (`src/rank.js`, same "small readable function, not a hidden score"
  philosophy as the feed ranking). Tap your rank badge on your profile to
  see exactly how many posts until the next tier. The app's own account
  (`NiteeshKeroEve`) is hardcoded to always show Supernova.
- **Starring, not liking.** The like button is a star that glows gold and
  pops when you tap it — a small reframe that fits a platform that shows
  you what's worth your attention rather than just counting hearts.

Feed modes are relabeled **Orbit** (the ranked, explainable feed) and
**Timeline** (chronological) — same underlying modes as before, new
names.

## Stack

- Backend: Node.js, Express, JWT auth, bcrypt password hashing.
- Database: [Turso](https://turso.tech) (a hosted, SQLite-compatible
  database — same SQL as before, just reachable over the network instead
  of a local file), via `@libsql/client`. Falls back to a local
  SQLite-compatible file (`data.local.db`) automatically when no Turso
  credentials are set, so it still runs with zero cloud setup for local
  testing.
- File storage: [Cloudflare R2](https://developers.cloudflare.com/r2/)
  for uploaded images/videos/documents, via the S3-compatible API
  (`@aws-sdk/client-s3`). Falls back to writing to `public/uploads/` on
  local disk when no R2 credentials are set.
- Frontend: plain HTML/CSS/JS, no build step, no framework — served
  directly by Express.

Both cloud fallbacks exist so you can still just `npm install && npm
start` with an empty `.env` and have a fully working app on your own
machine — the cloud services only kick in once you fill in their
credentials, which you need for hosting it somewhere that doesn't keep a
persistent local disk (see "Deploying it for real" below).

## Security

- Passwords are hashed with bcrypt; logins use signed JWTs. If `JWT_SECRET` is not set, the server uses a random secret for that run (so a token can never be forged with a known default), and warns you to set one.
- Login is rate-limited: 10 failed attempts per account name or IP lock login for 15 minutes.
- Signup requires an emailed one-time code (6 digits, 10-minute expiry, 5 attempts, 60-second resend cooldown).
- Every media, document and avatar URL a client sends is checked on the server: only this app's own `/uploads/...` paths and `http(s)` URLs are accepted, so a `javascript:` link can't be smuggled into someone's chat.
- Chat file uploads use an allow-list of document, image, audio and video types (no `.html`, `.svg` or scripts), all responses send `X-Content-Type-Options: nosniff`, and non-media uploads are served as downloads.
- All SQL uses parameterised queries.

## Running it locally

```bash
npm install
cp .env.example .env
npm start
```

Then open http://localhost:3000, create an account, and post.

With an empty `.env`, data is stored in `data.local.db` in the project
root (created automatically on first run) and uploads go to
`public/uploads/`. Fill in the Turso/R2 values in `.env` to use the real
cloud services instead, even while running locally.

## Deploying it for real (24/7 hosting, not from your own machine)

This app is built to run on a normal hosting platform's free tier —
[Render](https://render.com) is a solid pick (others like Railway or
Fly.io work too, the app doesn't care). Free tiers on all of these wipe
local disk on every restart, which is exactly why the database and file
uploads above point at Turso/R2 instead of local files.

1. **Get Turso and R2 set up first** (see `.env.example` for exactly
   which values you need from each) and put the values in your local
   `.env` to confirm the app runs correctly against them before
   deploying.
2. **If you already used the app with the old local `data.sqlite`** and
   want that data carried over: run `npm run migrate-to-turso` once,
   from this project folder, after step 1. It copies everything into
   Turso and leaves your old file untouched.
3. **Push this project to a GitHub repo** (Render deploys from GitHub).
4. On Render: **New → Web Service** → connect that repo. Build command:
   `npm install`. Start command: `npm start`.
5. Under the service's **Environment** tab, add every variable from your
   `.env` file (JWT_SECRET, the TURSO_* and R2_* values, SMTP_* if you
   set those up, etc.) — `.env` itself never gets uploaded to GitHub or
   read by Render, so this step is required.
6. Deploy. Render gives you a URL like `nova-xxxx.onrender.com` —
   confirm the app works there before moving your domain over.
7. **Point your domain at it:** in Render's service → Settings → Custom
   Domain, add your domain and copy the hostname it gives you. In
   Cloudflare → DNS, add a CNAME record for your domain pointing at that
   hostname (Cloudflare's "CNAME flattening" makes this work even at the
   root domain, not just a subdomain). Set Cloudflare's SSL/TLS mode to
   **Full** (not Flexible), since Render serves its own certificate.

Once your domain resolves to Render, you're done with `mac-start.sh` and
the Cloudflare Tunnel — the app is live independent of your Mac being on.

## Also included

- **Dynamic profiles.** Click any name or avatar to open a real profile
  page — bio, avatar, their posts, follower/following counts and lists.
  Edit your own from there (display name, bio, profile photo).
- **Real image uploads.** Posts and avatars accept an actual file (not
  just a pasted URL) — stored in Cloudflare R2 once configured, or
  `public/uploads/` locally otherwise.
- **Notifications.** Likes, comments, and follows generate a
  notification for the recipient, with an unread-count badge and a
  dropdown list, polled every 20s.
- **People search.** A search bar in the top nav finds users by username
  or display name, with follow buttons right in the results.
- **Comms (direct messages).** Real one-to-one private messaging — a
  "Comms" tab in the nav rail with its own unread badge, a two-pane
  inbox (conversation list + open thread) that takes over the full
  width of the app (the suggestions rail steps aside) the way a real
  messaging surface should, and a **Message** button on every profile
  that isn't your own. Well past basic chat:
  - Reply/quote a message, edit sent text messages, delete a message
    for yourself, or unsend it for both sides.
  - Reactions — double-tap (or the full emoji picker) to react, tap a
    reaction pill to see who reacted or to change/remove your own.
  - An emoji picker with a "recently used" row, a small built-in
    space-themed sticker pack (🚀🛸🪐☄️👽…), and a GIF picker (GIPHY
    search + trending) available the same way in messages, comments,
    and posts.
  - Read receipts (Sent/Seen), a typing indicator, and an
    online/"Active Xm ago" presence line, all built on the existing
    polling model rather than websockets.
  - Pin a message (shown in a pinned bar at the top of the thread),
    search within the open conversation, and send images with a
    full-screen viewer.
  - Per-chat nicknames, and pin/mute/archive controls on each
    conversation from a kebab menu.
  - **Delete chat.** Removes a conversation from your inbox only (the
    other person's copy is untouched) — it quietly reappears if they
    message you again, the same "delete for me" semantics WhatsApp and
    Instagram use. Available from the thread's own menu or a
    conversation row's kebab menu, with a confirmation first.
  - **Chat themes.** 11 space-themed color schemes (Supernova,
    Blackhole, Aurora, Solar Flare, Deep Space, Martian Dust, Lunar
    Silver, Galaxy Swirl, Ion Storm, Cosmic Dust, Void Mono) plus
    Default — pick one per conversation from the kebab menu. Each
    reskins the bubble colors and gives the thread a subtle themed
    background wash. A small colored dot on the conversation row shows
    which chats have a theme set.
  Delivery is real-time over WebSockets (Socket.IO) -- new messages,
  typing status, and read receipts all land instantly with no polling
  or refresh needed, alongside live likes, comments, and notification
  badges anywhere else in the app.

## Project structure

```
src/
  server.js         entrypoint, wires everything together
  db.js             SQLite schema (+ backward-compatible migrations)
  auth.js           JWT sign/verify middleware
  ranking.js        explainable smart-feed scoring
  notifications.js  shared helper for creating notifications
  routes/
    auth.js          register / login
    posts.js         create post, feed, like, comment
    users.js         profile, edit profile, follow, followers/following, search
    uploads.js       image upload (posts + avatars)
    notifications.js list notifications, mark read
    messages.js      direct messages: conversations, thread, send
    galaxy.js        social graph for the Galaxy explorer (1-hop, follows + followers)
  rank.js            cosmic rank tiers (shared by profiles and the Galaxy)
public/
  index.html, style.css, app.js   frontend (no build step, hash-based routing)
  uploads/                         uploaded images land here
```

## What's real vs. what's still a starting point

Real and working right now: accounts with hashed passwords, JWT sessions,
posting (with real image uploads), liking, commenting, following, two
feed modes with explainable ranking, dynamic profile pages with editable
bio/avatar, notifications, people search, direct messages (Comms), the
Galaxy social-graph explorer, a real-time layer over WebSockets
(messages, typing, read receipts, live likes/comments/notifications --
no polling), a GIF picker (GIPHY), and optional phone-number
verification via a one-time SMS/WhatsApp code (MessageCentral's Verify
Now API), stored server-side only and never exposed to the browser.

Deliberately left as extension points, because they're the kind of thing
worth building yourself for a portfolio rather than having handed to you
fully done: group chats, voice/video calls, an NSFW/content-safety
classifier for uploaded images, and end-to-end encryption.

## A note on scope

This is a genuine working app, not a demo with fake data — but it is not
a production-scale competitor to Instagram or Twitter, and no one builds
that alone in one sitting. What it is: a real, running, three-layer app
(auth, database, ranked feed) with one feature the big platforms
deliberately don't offer, which is a legitimately strong thing to point
to in a portfolio or an interview — much stronger than another
unconnected demo project, because you can explain every design decision
in it.
