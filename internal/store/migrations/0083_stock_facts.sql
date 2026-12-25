-- 0083_stock_facts.sql — ITC Wave 5, W5-03: company figures as first filed with the SEC, for the stock detail page.
-- Context only: nothing here feeds a score, a thesis, crypto_indicators or the composite. New tables only.
CREATE TABLE stock_facts (
    ticker       TEXT NOT NULL,
    tag          TEXT NOT NULL,            -- the SEC tag, e.g. 'Assets'
    period_start TEXT NOT NULL DEFAULT '', -- '' for a balance on one day
    period_end   TEXT NOT NULL,
    value        REAL NOT NULL,
    filed        TEXT NOT NULL,            -- day the value was FIRST filed; a later restatement is not stored
    PRIMARY KEY (ticker, tag, period_start, period_end)
) WITHOUT ROWID;
CREATE TABLE stock_facts_state (
    ticker     TEXT PRIMARY KEY,
    cik        TEXT NOT NULL DEFAULT '',
    name       TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL,              -- 'ok' | 'not_available' | 'error' (the last good rows stay)
    note       TEXT NOT NULL DEFAULT '',
    fetched_at INTEGER NOT NULL DEFAULT 0  -- last good fetch, unix seconds
);
CREATE TABLE stock_week_closes (           -- last close of each week, in today's share count (split-adjusted by Yahoo)
    ticker TEXT NOT NULL,
    date   TEXT NOT NULL,
    close  REAL NOT NULL,
    PRIMARY KEY (ticker, date)
) WITHOUT ROWID;
CREATE TABLE stock_splits (
    ticker TEXT NOT NULL,
    date   TEXT NOT NULL,
    ratio  REAL NOT NULL,                  -- new shares for one old share
    PRIMARY KEY (ticker, date)
) WITHOUT ROWID;
