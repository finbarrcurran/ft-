-- 0080_series_provider_shiller.sql — ITC Phase 1A Stage 2 batch B: allow provider 'shiller' in series_def.
-- SQLite cannot alter a CHECK constraint, so this is the documented 12-step table rebuild (sqlite.org/lang_altertable.html):
-- foreign keys OFF so that dropping the old table does not cascade-delete series_obs / series_state / shadow_snapshots,
-- copy every row unchanged, swap, foreign keys back ON. The column list and every other constraint are the same as 0079;
-- only the provider list gains 'shiller'. Nothing else is touched.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE series_def_new (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  family           TEXT NOT NULL CHECK (substr(family,1,1) IN ('C','M','T','X')),
  provider         TEXT NOT NULL CHECK (provider IN ('fred','coinmetrics','yahoo','derived','shiller')),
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
