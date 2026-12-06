-- 0079_series_shadow.sql — ITC indicator expansion, Phase 0: the shared series layer and shadow snapshots.
-- Everything here is new and separate. Nothing in this file touches crypto_indicators, crypto_indicator_snapshots,
-- crypto_composite_snapshots, crypto_indicator_weights or any scoring/alert code, and the composite never reads these
-- tables. series_obs is NOT append-only: a refetch upserts a changed value (provider revisions) and keeps fetched_at
-- for unchanged rows.

-- One row per series. The seed list in internal/cryptoindicators/definitions/series_seed.json is synced into this table at
-- boot; a row inserted here by hand is also picked up (a new series is a definition, not Go code).
CREATE TABLE IF NOT EXISTS series_def (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  family           TEXT NOT NULL CHECK (substr(family,1,1) IN ('C','M','T','X')),   -- scope-doc id, e.g. 'C12', 'T05'
  provider         TEXT NOT NULL CHECK (provider IN ('fred','coinmetrics','yahoo','derived')),
  provider_key     TEXT NOT NULL DEFAULT '',   -- FRED series id | 'asset:Metric' (Coin Metrics) | Yahoo symbol | '' for derived
  frequency        TEXT NOT NULL CHECK (frequency IN ('daily','weekly','monthly','quarterly')),
  unit             TEXT NOT NULL DEFAULT '',
  class            TEXT NOT NULL DEFAULT 'A' CHECK (class IN ('A','A?')),
  enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  derive_json      TEXT,                       -- JSON transform spec; NULL for fetched series
  stale_after_days INTEGER NOT NULL DEFAULT 6,
  attribution      TEXT NOT NULL DEFAULT '',
  note             TEXT NOT NULL DEFAULT '',
  updated_at       INTEGER NOT NULL
);

-- Observations, raw and derived, one narrow table.
CREATE TABLE IF NOT EXISTS series_obs (
  series_id   TEXT    NOT NULL REFERENCES series_def(id) ON DELETE CASCADE,
  obs_date    TEXT    NOT NULL,      -- 'YYYY-MM-DD' (date of the data, not of the fetch)
  value       REAL    NOT NULL,
  fetched_at  INTEGER NOT NULL,      -- unix seconds the value was last written (new or revised)
  PRIMARY KEY (series_id, obs_date)
) WITHOUT ROWID;

-- Per-series freshness. last_obs_date is the newest observation; last_error is empty after a good fetch.
CREATE TABLE IF NOT EXISTS series_state (
  series_id        TEXT PRIMARY KEY REFERENCES series_def(id) ON DELETE CASCADE,
  last_obs_date    TEXT,
  last_fetch_at    INTEGER,
  last_error       TEXT NOT NULL DEFAULT '',
  stale_after_days INTEGER NOT NULL DEFAULT 6
);

-- The daily shadow snapshot: the latest value of every enabled series. Separate from crypto_indicator_snapshots on purpose.
-- score stays NULL in Phase 0 (no scoring of shadow series yet). obs_date is the date of the value used.
CREATE TABLE IF NOT EXISTS shadow_snapshots (
  snapshot_date TEXT NOT NULL,        -- 'YYYY-MM-DD' UTC
  series_id     TEXT NOT NULL REFERENCES series_def(id) ON DELETE CASCADE,
  value         REAL,
  score         REAL,
  obs_date      TEXT,
  PRIMARY KEY (snapshot_date, series_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_shadow_snapshots_series ON shadow_snapshots (series_id, snapshot_date DESC);

-- Kill switch. Ships off, like Part B; Fin turns it on with the deploy. Validated in validPreferenceValue().
INSERT OR IGNORE INTO user_preferences (key, value, updated_at) VALUES ('series_shadow_enabled', 'off', strftime('%s','now'));
