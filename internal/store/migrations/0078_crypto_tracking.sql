-- 0078_crypto_tracking.sql — Crypto-46 tracking, step 1: Fin's chart-read levels per coin.
-- One row per (user, symbol, source): a source is a dated register ("Fin register 2026-11-01", "Fin levels 2026-11-13"),
-- so a newer read never overwrites an older one and every value carries its source and as-of date. Levels are
-- hand-read, never live: prices come from FT's own feeds and the distances are computed at read time.
-- Reads: GET /api/crypto-tracking and the crypto screener. Nothing else reads this table: no alert, no watchlist
-- level, no holdings level, no thesis code. crypto_index_members (list_version 2026-09-21) is not touched.

CREATE TABLE IF NOT EXISTS crypto_tracking (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  set_key       TEXT    NOT NULL CHECK (set_key IN ('visser46','extra')),   -- extra = a holding outside the 46
  symbol        TEXT    NOT NULL,                      -- upper case
  source        TEXT    NOT NULL,                      -- 'Fin register 2026-11-01'
  as_of         TEXT    NOT NULL,                      -- 'YYYY-MM-DD', the date of the read
  support_1     REAL, support_2 REAL, support_3 REAL,
  resistance_1  REAL, resistance_2 REAL, resistance_3 REAL,
  verdict       TEXT,                                  -- Wait | Avoid | text as written
  entry_trigger TEXT,
  stop_text     TEXT,                                  -- as written ('Daily close below 570')
  stop_price    REAL,                                  -- the number in it, when there is one
  dca_zone_1    TEXT, dca_zone_2 TEXT,
  note          TEXT,
  register_ref  TEXT    NOT NULL DEFAULT '',           -- 'Register!R2' (sheet and row in the workbook)
  flags         TEXT    NOT NULL DEFAULT '',           -- e.g. 'no_usd_pair'
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (user_id, symbol, source)
);
CREATE INDEX IF NOT EXISTS idx_crypto_tracking_user_symbol ON crypto_tracking (user_id, symbol, as_of DESC);
