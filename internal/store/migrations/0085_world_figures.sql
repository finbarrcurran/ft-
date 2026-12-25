-- 0085_world_figures.sql — ITC Wave 6, W6-03: the newest figure of a few indicators for every country, for the world table.
-- Replaced whole each week. Shadow data: shown on the International tab only.
CREATE TABLE world_figures (
    country   TEXT NOT NULL,          -- ISO 3166 alpha-3, EMU for the euro area
    name      TEXT NOT NULL,
    region    TEXT NOT NULL,
    indicator TEXT NOT NULL,          -- gdp, gdp_pc, growth, cpi, unemployment, policy, debt
    period    TEXT NOT NULL,          -- first day of the period
    value     REAL NOT NULL,
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (country, indicator)
) WITHOUT ROWID;
