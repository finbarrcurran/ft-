-- 0086_eia_outlook_forecasts.sql — removes forecasts stored as data. DBnomics' copy of EIA's outlook is the June 2026
-- edition, re-read since: its months from June 2026 on are forecasts. internal/series/dbnomics.go now stops at the edition.
DELETE FROM series_obs
 WHERE series_id IN ('eia_cosxpus','eia_conipus','eia_coripus','eia_mgtspus','eia_mgropus','eia_dfpspus','eia_dfropus')
   AND obs_date >= '2026-06-01';
UPDATE series_state
   SET last_obs_date = (SELECT MAX(o.obs_date) FROM series_obs o WHERE o.series_id = series_state.series_id)
 WHERE series_id IN ('eia_cosxpus','eia_conipus','eia_coripus','eia_mgtspus','eia_mgropus','eia_dfpspus','eia_dfropus');
