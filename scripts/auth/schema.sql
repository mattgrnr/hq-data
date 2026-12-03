-- HQ accounts (D1 database hq-accounts). Nothing here is a password: sign-in is Apple, Google or a one-time email code.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL,              -- how they first signed up: apple, google, email
  apple_sub TEXT UNIQUE,
  google_sub TEXT UNIQUE,
  opt_in INTEGER NOT NULL DEFAULT 0, -- agreed to occasional updates
  admin INTEGER NOT NULL DEFAULT 0,  -- can open /admin
  free_until INTEGER,                -- premium on the house until this time
  pw_hash TEXT,                      -- PBKDF2-SHA256 with its own salt; never the password itself
  email_ok INTEGER NOT NULL DEFAULT 1, -- 0 until Apple, Google or an admin vouches for the email
  prefs TEXT,                        -- JSON: My books, home sport, show finished games, odds format
  welcomed INTEGER,                  -- when the admin's welcome email went out
  name TEXT,                         -- full name (private), first + last
  first_name TEXT,
  last_name TEXT,
  nick TEXT,                         -- optional nickname, what groups see
  username TEXT,                     -- lowercase, unique, a second way to sign in
  photo_v INTEGER,                   -- when the profile photo was last changed (null = none)
  setup_mailed INTEGER,              -- when the finish-setup email went out
  terms_at INTEGER,                  -- when they agreed to the Terms of Use (scrolled through and ticked I agree)
  age_ok INTEGER NOT NULL,           -- when they confirmed 21+
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
-- one row per signed-in browser per site; the cookie holds the token, this holds only its hash
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  site TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
-- email sign-in codes: hashed, ten minutes, five tries
CREATE TABLE IF NOT EXISTS codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,   -- codes sent in the current hour
  window_start INTEGER NOT NULL
);
-- a new sign-in waiting for the 21+ step
CREATE TABLE IF NOT EXISTS pending (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  method TEXT NOT NULL,
  sub TEXT,
  next TEXT,
  expires_at INTEGER NOT NULL
);
-- one-time passes that carry a Total HQ sign-in over to a sport site (60 seconds)
CREATE TABLE IF NOT EXISTS handoffs (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
-- which sites each account opened, one row per day
CREATE TABLE IF NOT EXISTS visits (
  user_id TEXT NOT NULL,
  site TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (user_id, site, day)
);
CREATE INDEX IF NOT EXISTS visits_day ON visits(day);
-- one-time links to set or reset a password (made from the admin page, or emailed once email is connected)
CREATE TABLE IF NOT EXISTS setup (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
-- wrong passwords per email: five in a row locks that account for 15 minutes
CREATE TABLE IF NOT EXISTS attempts (
  email TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);
-- Groups (scripts/auth/groups.js creates these itself on first use)
CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT NOT NULL, invite TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (group_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, joined_at INTEGER NOT NULL, PRIMARY KEY (group_id, user_id));
CREATE INDEX IF NOT EXISTS members_user ON members(user_id);
-- a posted betslip: its legs, the price when posted, and its result once every leg settles (graded from the box scores)
CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, user_id TEXT NOT NULL, slip_id TEXT NOT NULL, legs TEXT NOT NULL, bk TEXT, odds INTEGER, note TEXT, created_at INTEGER NOT NULL, week TEXT NOT NULL, first_at INTEGER, last_at INTEGER, status TEXT NOT NULL DEFAULT 'open', res TEXT, units REAL, settled_at INTEGER, checked_at INTEGER NOT NULL DEFAULT 0, UNIQUE (group_id, slip_id));
CREATE INDEX IF NOT EXISTS posts_group ON posts(group_id, created_at);
CREATE INDEX IF NOT EXISTS posts_open ON posts(status, first_at);
CREATE TABLE IF NOT EXISTS tails (post_id TEXT NOT NULL, user_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (post_id, user_id));
-- what's-new emails: drafts wait for the admin, then go to everyone with opt_in = 1 (scripts/auth/news.js creates this itself)
CREATE TABLE IF NOT EXISTS news (id TEXT PRIMARY KEY, subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sent_at INTEGER, sent_to INTEGER, send_at INTEGER);

-- profile photos: a 256px JPEG, base64
CREATE TABLE IF NOT EXISTS photos (user_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lc ON users(lower(username));

-- 2-step sign-in (scripts/auth/twofa.js creates these itself on first use): the app key sealed with TOTP_KEY, backup codes as hashes
CREATE TABLE IF NOT EXISTS totp (user_id TEXT PRIMARY KEY, secret TEXT NOT NULL, on_at INTEGER, last_step INTEGER NOT NULL DEFAULT 0, backup TEXT, fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
-- a sign-in waiting for its 2-step code (10 minutes, five tries)
CREATE TABLE IF NOT EXISTS mfa (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, next TEXT, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
-- deleting an account (scripts/auth/leaving.js creates these itself): switched off now, erased by the daily job after 30 days
CREATE TABLE IF NOT EXISTS leaving (user_id TEXT PRIMARY KEY, delete_at INTEGER NOT NULL, asked_at INTEGER NOT NULL);
-- a sign-in to an account on its way out, waiting on Keep my account (15 minutes)
CREATE TABLE IF NOT EXISTS restore (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, next TEXT, expires_at INTEGER NOT NULL);
-- admin (scripts/auth/admin.js creates these itself): every admin action, private notes per member, suspended accounts
CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, admin_id TEXT NOT NULL, user_id TEXT, action TEXT NOT NULL, detail TEXT);
CREATE INDEX IF NOT EXISTS admin_log_user ON admin_log(user_id, at);
CREATE TABLE IF NOT EXISTS admin_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, at INTEGER NOT NULL, admin_id TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS suspended (user_id TEXT PRIMARY KEY, at INTEGER NOT NULL, reason TEXT);
-- support (scripts/auth/support.js creates these itself): one row per request, its messages, and a per-email/per-device hourly limit
CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, user_id TEXT, email TEXT NOT NULL, topic TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', verified INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER);
CREATE TABLE IF NOT EXISTS ticket_msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id TEXT NOT NULL, at INTEGER NOT NULL, admin INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS support_rate (k TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL);
-- sign-in, sign-up, code and reset attempts per network (total.js creates this itself); rows older than a day are cleared daily
CREATE TABLE IF NOT EXISTS ip_limits (k TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL);
-- email confirmation links (total.js creates this itself): confirming sets users.email_ok
CREATE TABLE IF NOT EXISTS confirms (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS confirm_sent (user_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
-- an email change waiting on the link sent to the new address, 24 hours (email.js creates this itself)
CREATE TABLE IF NOT EXISTS email_changes (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, new_email TEXT NOT NULL, expires_at INTEGER NOT NULL);
