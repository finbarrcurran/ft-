-- 0081_series_provider_open.sql — ITC Wave 1, W1-05: new series providers (alternativeme, defillama).
-- The provider list lives in Go (Def.Validate runs on every definition before it is written), so the CHECK only asks for
-- a non-empty name from now on and a new provider no longer needs a table rebuild. Same rebuild as 0080 (SQLite cannot
-- alter a CHECK): foreign keys OFF so that dropping the old table does not cascade to series_obs / series_state /
-- shadow_snapshots, every row copied unchanged, every other column and constraint the same.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE series_def_new (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  family           TEXT NOT NULL CHECK (substr(family,1,1) IN ('C','M','T','X')),
  provider         TEXT NOT NULL CHECK (provider <> ''),
  provider_key     TEXT NOT NULL DEFAULT '',
  frequency        TEXT NOT NULL CHECK (frequency IN ('daily','weekly','monthly','quarterly')),
  unit             TEXT NOT NULL DEFAULT '',
  class            TEXT NOT NULL DEFAULT 'A' CHECK (class IN ('A','A?')),
  enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  derive_json      TEXT,
  stale_after_days INTEGER NOT NULL DEFAULT 6,
  attribution      TEXT NOT NULL DEFAULT '',
  note             TEXT NOT NULL DEFAULT '',
  updated_at       INTEGER NOT NULL
);
INSERT INTO series_def_new (id, name, family, provider, provider_key, frequency, unit, class, enabled, derive_json, stale_after_days, attribution, note, updated_at)
  SELECT id, name, family, provider, provider_key, frequency, unit, class, enabled, derive_json, stale_after_days, attribution, note, updated_at FROM series_def;
DROP TABLE series_def;
ALTER TABLE series_def_new RENAME TO series_def;
COMMIT;
PRAGMA foreign_keys = ON;
