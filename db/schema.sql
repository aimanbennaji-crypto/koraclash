-- =============================================================================
-- Legends Clash (ليجندز كلاش) — Hardened Free-Tier Backend Schema (v10)
-- Compatible with Cloudflare D1 (SQLite) & adaptable to Supabase (PostgreSQL)
-- Zero-cost default: app works 100% client-side with localStorage until enabled.
-- =============================================================================

-- 1) Shared Matchup & Weekly Unlock Votes (legacy aggregate table)
CREATE TABLE IF NOT EXISTS votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_key TEXT NOT NULL,            -- e.g. 'players:messi|ronaldo' or 'weekly:2026-W51'
  choice_id TEXT NOT NULL,           -- player/club ID
  voter_hash TEXT NOT NULL,          -- SHA-256 salted hash of IP/session (never store raw IP!)
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(poll_key, voter_hash)
);

CREATE INDEX IF NOT EXISTS idx_votes_poll_choice ON votes(poll_key, choice_id);

-- 2) Simple Rate-Limiting Log (prevent automated double-spam)
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,       -- e.g. 'vote:<ip_hash>:<YYYY-MM-DDTHH:MM>'
  hits INTEGER NOT NULL DEFAULT 1,
  window_start TEXT NOT NULL
);

-- 3) Strict Once-Per-Day Privacy-Safe Voting Table
-- Stores SHA-256(salt:YYYY-MM-DD:ip) instead of raw IP addresses.
CREATE TABLE IF NOT EXISTS daily_votes (
  poll_id    TEXT NOT NULL,
  vote_date  TEXT NOT NULL, -- UTC YYYY-MM-DD
  ip_hash    TEXT NOT NULL, -- SHA-256 hex digest (no raw IP stored)
  choice_id  TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (poll_id, vote_date, ip_hash)
);

CREATE INDEX IF NOT EXISTS idx_daily_votes_poll_choice
  ON daily_votes (poll_id, choice_id);

-- 4) Weekly Trivia Challenge Entries (Canonical v6/v10 Schema — single definition)
-- Stores SHA-256 hashed email; only the optional sanitized nickname is public.
CREATE TABLE IF NOT EXISTS trivia_entries (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  challenge_id TEXT NOT NULL,
  email_hash   TEXT NOT NULL,
  nickname     TEXT NOT NULL DEFAULT 'Anonymous',
  answer_index INTEGER NOT NULL CHECK (answer_index BETWEEN 0 AND 3),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(challenge_id, email_hash)
);

CREATE INDEX IF NOT EXISTS idx_trivia_entries_challenge
  ON trivia_entries (challenge_id, created_at);

-- 5) Non-Monetary `kora` Loyalty Points Ledger & Leaderboard
-- Strictly free contest/reward points (no cash or crypto value).
CREATE TABLE IF NOT EXISTS kora_ledger (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_email_hash TEXT NOT NULL,
  nickname        TEXT NOT NULL DEFAULT 'Fan',
  action_type     TEXT NOT NULL, -- weekly_trivia | daily_guess | matchup_vote | weekly_poll
  points_delta    INTEGER NOT NULL,
  ref_key         TEXT NOT NULL, -- YYYY-MM-DD or cycleId/matchupId
  season_id       TEXT NOT NULL DEFAULT '2026-S1',
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_email_hash, action_type, ref_key)
);

CREATE INDEX IF NOT EXISTS idx_kora_ledger_season_user
  ON kora_ledger (season_id, user_email_hash);

-- Uses the user's most recent nickname by row id (instead of alphabetical MAX)
CREATE VIEW IF NOT EXISTS kora_leaderboard AS
  SELECT
    l.season_id,
    l.user_email_hash,
    (
      SELECT l2.nickname
      FROM kora_ledger l2
      WHERE l2.season_id = l.season_id
        AND l2.user_email_hash = l.user_email_hash
      ORDER BY l2.id DESC
      LIMIT 1
    ) AS nickname,
    SUM(l.points_delta) AS total_points,
    MAX(l.created_at) AS last_activity
  FROM kora_ledger l
  GROUP BY l.season_id, l.user_email_hash
  ORDER BY total_points DESC, last_activity ASC;

-- =============================================================================
-- Backup Guidance (Free Tier):
-- - Cloudflare D1:  wrangler d1 export koraclash-db --output=backup-$(date +%F).sql
-- - Supabase:       Settings -> Database -> Scheduled Backups / pg_dump CLI
-- - Static Data:    data/stats.json & data/weekly.json are versioned in Git automatically.
-- =============================================================================
