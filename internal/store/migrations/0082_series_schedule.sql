-- 0082_series_schedule.sql — ITC Wave 2, W2-00: when a shared series is fetched and whether it gets a daily shadow snapshot.
-- Two plain columns, no table rebuild. Every existing row keeps today's behaviour: the 00:45 UTC job, with a snapshot.
-- The allowed values are checked in Go (Def.Validate). Must run after 0081, which rebuilds series_def.
ALTER TABLE series_def ADD COLUMN schedule TEXT NOT NULL DEFAULT 'daily';
ALTER TABLE series_def ADD COLUMN snapshot INTEGER NOT NULL DEFAULT 1;
