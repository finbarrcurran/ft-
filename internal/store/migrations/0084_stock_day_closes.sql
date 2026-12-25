-- 0084_stock_day_closes.sql — ITC Wave 5, W5-05: a year of daily closes for stocks held or watched, for the sector heatmap.
-- Replaced whole each night, so every close is in today's share count. price_history is left alone: it has no rows for most
-- watched stocks and other features read it.
CREATE TABLE stock_day_closes (
    ticker TEXT NOT NULL,
    date   TEXT NOT NULL,
    close  REAL NOT NULL,
    PRIMARY KEY (ticker, date)
) WITHOUT ROWID;
