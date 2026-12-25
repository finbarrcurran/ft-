-- 0087_ilo_unemployment.sql — yearly unemployment now comes from ILO's own file, which marks the figures that rest on a
-- country's data. The World Bank's copy had projections for 2025: those go, with everything worked out from them. The real
-- figures come back with the next weekly run (or ft series-backfill, ft world-figures).
ALTER TABLE world_figures ADD COLUMN modelled INTEGER NOT NULL DEFAULT 0; -- 1: an estimate, not the country's own figure
DELETE FROM world_figures WHERE indicator = 'unemployment';
DELETE FROM series_obs
 WHERE series_id IN ('intl_une_cn','intl_youth_cn','intl_uney_us','intl_uney_ez','intl_uney_uk','intl_uney_jp',
                     'intl_w_unemployment','intl_w_unemployment_cov','intl_unesp_us','intl_unesp_ez','intl_unesp_uk','intl_unesp_jp','intl_unesp_cn',
                     'intl_prod_level_cn','intl_prod_cn')
   AND obs_date >= '2025-01-01';
UPDATE series_state
   SET last_obs_date = (SELECT MAX(o.obs_date) FROM series_obs o WHERE o.series_id = series_state.series_id)
 WHERE series_id IN ('intl_une_cn','intl_youth_cn','intl_uney_us','intl_uney_ez','intl_uney_uk','intl_uney_jp',
                     'intl_w_unemployment','intl_w_unemployment_cov','intl_unesp_us','intl_unesp_ez','intl_unesp_uk','intl_unesp_jp','intl_unesp_cn',
                     'intl_prod_level_cn','intl_prod_cn');
