package cryptoindicators

import _ "embed"

// SeriesSeedJSON is the Phase 0 shared-series seed list (ITC indicator expansion): FRED, Coin Metrics Community and
// Yahoo series, plus derived ones. It sits beside crypto_indicators.json but feeds only internal/series; the scored
// indicators and the composite never read it.
//
//go:embed definitions/series_seed.json
var SeriesSeedJSON []byte

// MacroSeedJSON holds the display-only series behind the "More charts" pickers (ITC Wave 2), one per line. Their own jobs
// fetch them (schedule "national" or "states"), and they get no daily snapshot. A chart is an entry in web/macro-charts.js.
//
//go:embed definitions/macro_seed.json
var MacroSeedJSON []byte
