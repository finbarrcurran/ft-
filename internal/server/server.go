// Package server is the HTTP surface: routes, handlers, middleware.
//
// Phase 8 skeleton: only /healthz is wired up. Auth/holdings/bot handlers
// will be added as the port progresses.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"ft/internal/config"
	"ft/internal/cryptoindicators"
	"ft/internal/cryptoscreener"
	"ft/internal/cryptotheses"
	"ft/internal/domain"
	"ft/internal/etorosync"
	"ft/internal/llm"
	"ft/internal/macroregime"
	"ft/internal/nexus"
	"ft/internal/oauth"
	"ft/internal/refresh"
	"ft/internal/scorecards"
	"ft/internal/signals"
	"ft/internal/store"
	"ft/internal/theses"
	"ft/internal/videodigest"
	"ft/internal/web"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

const sessionCookieName = "ft_session"

type Server struct {
	oauth            *oauth.Service // SC-41b OAuth server for the claude.ai connector (nil when FT_BASE_URL is unset)
	loginFail        *oauth.Limiter // failed logins per client IP
	loginAll         *oauth.Limiter // failed logins overall
	cfg              *config.Config
	store            *store.Store
	refresh          *refresh.Service
	llm              *llm.Service                     // Spec 9c.1; nil-safe — handlers guard
	scorecards       *scorecards.Service              // Spec 9g
	cryptoAdapters   *cryptotheses.Service            // Spec 9l adapter CRUD
	cryptoTheses     *cryptotheses.ThesisService      // Spec 9l thesis read
	cryptoCascade    *cryptotheses.CascadeService     // Spec 9l cascade engine
	cryptoWrite      *cryptotheses.ThesisWriteService // Spec 9l D25 thesis write
	theses           *theses.Engine                   // Spec 15; nil-safe when FT_GITHUB_TOKEN unset
	cryptoIndicators *cryptoindicators.Service        // Spec 9e Phase 1
	signals          *signals.Service                 // Spec 9k Phase A
	macroRegime      *macroregime.Service             // Spec 9p
	cryptoScreener   *cryptoscreener.Service          // SC-21 crypto market screener
	nexus            *nexus.Service                   // SC-36 AI Nexus tab
	videoDigest      *videodigest.Service             // SC-43 P1 video digest
	etoroSync        *etorosync.Service               // SC-42 eToro direct sync
	mux              *http.ServeMux
}

func New(cfg *config.Config, st *store.Store, llmSvc *llm.Service) *Server {
	s := &Server{
		cfg:            cfg,
		store:          st,
		refresh:        refresh.New(st),
		llm:            llmSvc,
		scorecards:     scorecards.New(st.DB),
		cryptoAdapters: cryptotheses.New(st.DB),
		cryptoTheses:   cryptotheses.NewThesisService(st.DB),
		cryptoCascade:  cryptotheses.NewCascade(st.DB),
		// cryptoWrite wired AFTER ctor because it depends on cryptoAdapters + cryptoCascade
		// (assigned in the line after this struct closes — see below).
		theses: theses.New(st.DB, cfg.ThesisRepoDir, cfg.ThesisRepoOwner,
			cfg.ThesisRepoName, cfg.GitHubToken),
		cryptoIndicators: cryptoindicators.New(st.DB), // Spec 9e Phase 1
		signals:          signals.New(st.DB),          // Spec 9k Phase A
		macroRegime:      macroregime.New(st.DB),      // Spec 9p
		cryptoScreener:   cryptoscreener.New(),        // SC-21 crypto market screener
		nexus:            nexus.New(st),               // SC-36 AI Nexus tab
		mux:              http.NewServeMux(),
	}
	s.cryptoWrite = cryptotheses.NewThesisWriteService(st.DB, s.cryptoAdapters, s.cryptoCascade)
	s.cryptoScreener.Members = func(ctx context.Context) ([]cryptoscreener.IndexMember, error) { // Jordi-46 Phase 1
		ms, err := st.ListCryptoIndexMembers(ctx, "visser46")
		if err != nil {
			return nil, err
		}
		var out []cryptoscreener.IndexMember
		for _, m := range ms {
			if m.AssetKind == "token" && m.CoinGeckoID != nil {
				out = append(out, cryptoscreener.IndexMember{CoinGeckoID: *m.CoinGeckoID, Vertical: m.Vertical})
			}
		}
		return out, nil
	}
	s.videoDigest = videodigest.New(st.DB, llmSvc, os.Getenv("FT_VIDEO_DIGEST_ROOT")) // SC-43 P1
	s.videoDigest.ReadChartFrames = true                                              // SC-54: chart frames of public videos
	s.videoDigest.ExtractV5Items = true                                               // SC-53: v5 items after each ingest
	s.videoDigest.VoteRuns = 3                                                        // SC-52: newest Jordi digest = majority of 3 extractions
	s.etoroSync = etorosync.New(st, os.Getenv("FT_ETORO_API_BASE"),
		os.Getenv("FT_ETORO_API_KEY"), os.Getenv("FT_ETORO_USER_KEY")) // SC-42
	s.initOAuth()
	s.routes()
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if rec := recover(); rec != nil {
			slog.Error("panic in handler", "err", rec, "path", r.URL.Path)
			writeError(w, http.StatusInternalServerError, "internal error")
		}
	}()
	s.mux.ServeHTTP(w, r)
}

func (s *Server) routes() {
	// Health
	s.mux.HandleFunc("GET /healthz", s.healthz)

	// Auth — public (no cookie required).
	s.mux.HandleFunc("GET /api/auth/state", s.handleAuthState)
	s.mux.HandleFunc("POST /api/auth/setup", s.handleSetup)
	s.mux.HandleFunc("POST /api/auth/login", s.handleLogin)

	// Auth — requires session cookie.
	s.mux.HandleFunc("POST /api/auth/logout", s.requireUser(s.handleLogout))
	s.mux.HandleFunc("GET /api/auth/me", s.requireUser(s.handleMe))

	// Holdings — requires session cookie.
	s.mux.HandleFunc("GET /api/holdings/stocks", s.requireUser(s.handleListStocks))
	s.mux.HandleFunc("GET /api/holdings/crypto", s.requireUser(s.handleListCrypto))

	// Holdings CRUD (Spec 3) — every mutation writes one audit row.
	s.mux.HandleFunc("POST /api/holdings/stocks", s.requireUser(s.handleCreateStock))
	s.mux.HandleFunc("PUT /api/holdings/stocks/{id}", s.requireUser(s.handleUpdateStock))
	s.mux.HandleFunc("DELETE /api/holdings/stocks/{id}", s.requireUser(s.handleSoftDeleteStock))
	s.mux.HandleFunc("POST /api/holdings/stocks/{id}/restore", s.requireUser(s.handleRestoreStock))
	s.mux.HandleFunc("GET /api/holdings/stocks/deleted", s.requireUser(s.handleListDeletedStocks))
	s.mux.HandleFunc("POST /api/holdings/crypto", s.requireUser(s.handleCreateCrypto))
	s.mux.HandleFunc("PUT /api/holdings/crypto/{id}", s.requireUser(s.handleUpdateCrypto))
	s.mux.HandleFunc("DELETE /api/holdings/crypto/{id}", s.requireUser(s.handleSoftDeleteCrypto))
	s.mux.HandleFunc("POST /api/holdings/crypto/{id}/restore", s.requireUser(s.handleRestoreCrypto))
	s.mux.HandleFunc("GET /api/holdings/crypto/deleted", s.requireUser(s.handleListDeletedCrypto))
	s.mux.HandleFunc("GET /api/audit", s.requireUser(s.handleListAudit))

	// Summary — aggregate KPIs + donut SVGs.
	s.mux.HandleFunc("GET /api/summary", s.requireUser(s.handleSummary))

	// Market status — /api/marketstatus is the back-compat shape (US only);
	// /api/marketstatus/all is the multi-exchange Spec 5 endpoint.
	s.mux.HandleFunc("GET /api/marketstatus", s.requireUser(s.handleMarketStatus))
	s.mux.HandleFunc("GET /api/marketstatus/all", s.requireUser(s.handleMarketStatusAll))

	// Refresh — accepts cookie OR bearer token (humans + bot both call this).
	s.mux.HandleFunc("POST /api/refresh", s.requireUserOrToken(s.handleRefresh))
	s.mux.HandleFunc("GET /api/refresh-status", s.requireUserOrToken(s.handleRefreshStatus))

	// Import / export — requires session cookie.
	s.mux.HandleFunc("POST /api/import/preview", s.requireUser(s.handleImportPreview))
	s.mux.HandleFunc("POST /api/import/apply", s.requireUser(s.handleImportApply))
	s.mux.HandleFunc("GET /api/export.xlsx", s.requireUser(s.denyInDemo(s.handleExport)))
	// v1.5: per-tab CSV download (stocks | crypto | watchlist).
	s.mux.HandleFunc("GET /api/export.csv", s.requireUser(s.denyInDemo(s.handleExportCSV)))

	// Heatmap — requires session cookie. Returns an SVG document.
	s.mux.HandleFunc("GET /api/heatmap.svg", s.requireUser(s.handleHeatmap))

	// News + Fear&Greed — requires session cookie.
	s.mux.HandleFunc("GET /api/news/market", s.requireUser(s.handleMarketNews))
	s.mux.HandleFunc("GET /api/news/crypto", s.requireUser(s.handleCryptoNews))
	s.mux.HandleFunc("GET /api/feargreed", s.requireUser(s.handleFearGreed))
	s.mux.HandleFunc("GET /api/feargreed/stocks", s.requireUser(s.handleFearGreedStocks))

	// Spec 9b: regime overlay. Cookie OR token auth so the bot's /regime
	// command can read state without holding a session.
	s.mux.HandleFunc("GET /api/regime", s.requireUserOrToken(s.handleGetRegime))
	s.mux.HandleFunc("POST /api/regime/jordi", s.requireUser(s.handleSetJordiRegime))
	s.mux.HandleFunc("POST /api/regime/cowen/manual", s.requireUser(s.handleSetCowenManual))
	s.mux.HandleFunc("POST /api/regime/cowen/auto", s.requireUser(s.handleSetCowenAuto))
	s.mux.HandleFunc("GET /api/regime/proposal", s.requireUser(s.handleRegimeProposal))                 // SC-52 P1
	s.mux.HandleFunc("POST /api/regime/proposal/approve", s.requireUser(s.handleRegimeProposalApprove)) // SC-52 P1
	s.mux.HandleFunc("POST /api/regime/proposal/set", s.requireUser(s.handleRegimeProposalSet))         // SC-52 P1
	s.mux.HandleFunc("POST /api/regime/proposal/dismiss", s.requireUser(s.handleRegimeProposalDismiss)) // SC-52 P1
	s.mux.HandleFunc("GET /api/regime/history", s.requireUser(s.handleListRegimeHistory))

	// Spec 9p — Macro Regime & Sector Rotation.
	s.mux.HandleFunc("GET /api/macro/regime", s.requireUserOrToken(s.handleMacroRegime))
	s.mux.HandleFunc("POST /api/macro/refresh", s.requireUser(s.handleMacroRefresh))
	s.mux.HandleFunc("POST /api/macro/ism", s.requireUser(s.handleMacroSetISM))
	s.mux.HandleFunc("GET /api/macro/playbook", s.requireUser(s.handleMacroListPlaybook))
	s.mux.HandleFunc("POST /api/macro/playbook", s.requireUser(s.handleMacroUpsertPlaybook))
	s.mux.HandleFunc("DELETE /api/macro/playbook/{id}", s.requireUser(s.handleMacroDeletePlaybook))

	// Spec 9b D9: screener — S&P sample with live overlay + filters.
	s.mux.HandleFunc("GET /api/screener", s.requireUser(s.handleScreener))
	// SC-21: crypto market screener — CoinGecko top-250 + DefiLlama TVL.
	s.mux.HandleFunc("GET /api/crypto-screener", s.requireUser(s.handleCryptoScreener))
	s.mux.HandleFunc("GET /api/crypto-tracking", s.requireUser(s.handleCryptoTracking)) // Crypto-46 tracking step 1
	s.mux.HandleFunc("GET /api/crypto-index/{key}", s.requireUser(s.handleCryptoIndex)) // Jordi-46 Phase 1: reference list
	s.mux.HandleFunc("GET /api/crypto-index/{key}/breadth", s.requireUser(s.handleCryptoIndexBreadth)) // Jordi-46 Part B

	// Spec 9c: per-holding levels (S/R candidates + suggested SL/TP/R-mult).
	// Token-or-cookie so the bot's /levels command works.
	s.mux.HandleFunc("GET /api/holdings/stocks/{id}/levels", s.requireUserOrToken(s.handleStockLevels))
	s.mux.HandleFunc("GET /api/holdings/crypto/{id}/levels", s.requireUserOrToken(s.handleCryptoLevels))
	// Spec 9c D9: Percoco auto-scoring (6/8 questions).
	s.mux.HandleFunc("POST /api/holdings/stocks/{id}/autoscore", s.requireUser(s.handleStockAutoscore))
	s.mux.HandleFunc("POST /api/holdings/crypto/{id}/autoscore", s.requireUser(s.handleCryptoAutoscore))
	// Spec 9c D12/D13/D16: portfolio risk dashboard + daily snapshot.
	s.mux.HandleFunc("GET /api/risk/dashboard", s.requireUserOrToken(s.handleRiskDashboard))
	s.mux.HandleFunc("POST /api/risk/snapshot", s.requireUserOrToken(s.denyInDemo(s.handleRiskSnapshot)))

	// Spec 9c.1: LLM cost-discipline endpoints. Token-or-cookie so the bot's
	// /llm command can read state and (optionally) toggle pause from the phone.
	s.mux.HandleFunc("GET /api/llm/spend", s.requireUserOrToken(s.handleLLMSpend))
	s.mux.HandleFunc("GET /api/llm/log", s.requireUserOrToken(s.handleLLMLog))
	s.mux.HandleFunc("POST /api/llm/pause", s.requireUserOrToken(s.handleLLMPause))
	s.mux.HandleFunc("POST /api/llm/override", s.requireUserOrToken(s.handleLLMOverride))
	s.mux.HandleFunc("POST /api/llm/override/clear", s.requireUserOrToken(s.handleLLMOverrideClear))

	// Spec 9d: Performance & retrospective endpoints.
	s.mux.HandleFunc("GET /api/performance/overview", s.requireUserOrToken(s.handlePerformanceOverview))
	s.mux.HandleFunc("GET /api/performance/cohorts", s.requireUserOrToken(s.handlePerformanceCohorts))
	s.mux.HandleFunc("GET /api/performance/calibration", s.requireUserOrToken(s.handlePerformanceCalibration))
	s.mux.HandleFunc("GET /api/performance/cohort/{key}", s.requireUserOrToken(s.handlePerformanceCohortDrill))
	s.mux.HandleFunc("GET /api/performance/export.csv", s.requireUserOrToken(s.handlePerformanceExport))

	// SC-17 Phase 1: eToro statement importer → annual + YTD performance.
	s.mux.HandleFunc("POST /api/etoro/import/preview", s.requireUser(s.handleEtoroImportPreview))
	s.mux.HandleFunc("POST /api/etoro/import/apply", s.requireUser(s.handleEtoroImportApply))
	s.mux.HandleFunc("GET /api/etoro/performance", s.requireUser(s.handleEtoroPerformance))
	s.mux.HandleFunc("GET /api/etoro/trade-stats", s.requireUser(s.handleEtoroTradeStats))                                   // SC-51
	s.mux.HandleFunc("GET /api/etoro/capital-flows", s.requireUser(s.handleEtoroCapitalFlows))                               // SC-52 P4
	s.mux.HandleFunc("POST /api/etoro/capital-flows", s.requireUser(s.handleEtoroCapitalFlowAdd))                            // SC-52 P4 manual fallback
	s.mux.HandleFunc("DELETE /api/etoro/capital-flows/{id}", s.requireUser(s.handleEtoroCapitalFlowDelete))                  // SC-52 P4
	s.mux.HandleFunc("GET /api/etoro/sync", s.requireUser(s.handleEtoroSyncStatus))                                          // SC-42
	s.mux.HandleFunc("POST /api/etoro/sync", s.requireUser(s.handleEtoroSyncRun))                                            // SC-42
	s.mux.HandleFunc("GET /api/etoro/reconcile/proposals", s.requireUser(s.handleEtoroProposals))                            // SC-44
	s.mux.HandleFunc("POST /api/etoro/reconcile/proposals/{id}/approve", s.requireUser(s.handleEtoroProposalDecision(true))) // SC-44
	s.mux.HandleFunc("POST /api/etoro/reconcile/proposals/{id}/dismiss", s.requireUser(s.handleEtoroProposalDecision(false)))
	s.mux.HandleFunc("POST /api/etoro/reconcile/preview", s.requireUser(s.handleEtoroReconcilePreview))
	s.mux.HandleFunc("POST /api/etoro/reconcile/apply", s.requireUser(s.handleEtoroReconcileApply))

	// Spec 10: Transactions + dividends + tax lots.
	s.mux.HandleFunc("GET /api/transactions", s.requireUser(s.handleListTransactions))
	s.mux.HandleFunc("POST /api/transactions", s.requireUser(s.handleCreateTransaction))
	s.mux.HandleFunc("POST /api/transactions/{id}/supersede", s.requireUser(s.handleSupersedeTransaction))
	s.mux.HandleFunc("GET /api/holdings/stocks/{id}/taxlots", s.requireUser(s.handleStockTaxLots))
	s.mux.HandleFunc("GET /api/holdings/crypto/{id}/taxlots", s.requireUser(s.handleCryptoTaxLots))
	s.mux.HandleFunc("GET /api/dividends", s.requireUser(s.handleListDividends))
	s.mux.HandleFunc("POST /api/dividends", s.requireUser(s.handleCreateDividend))
	s.mux.HandleFunc("POST /api/transactions/import", s.requireUser(s.handleImportTransactions))

	// Spec 11: Thesis notes (cookie-or-token so bot's /note works).
	s.mux.HandleFunc("GET /api/notes", s.requireUserOrToken(s.handleListNotes))
	s.mux.HandleFunc("POST /api/notes", s.requireUserOrToken(s.handleCreateNote))
	s.mux.HandleFunc("PUT /api/notes/{id}", s.requireUserOrToken(s.handleUpdateNote))
	s.mux.HandleFunc("DELETE /api/notes/{id}", s.requireUserOrToken(s.handleDeleteNote))
	s.mux.HandleFunc("GET /api/notes/stale", s.requireUserOrToken(s.handleStaleNotes))
	s.mux.HandleFunc("GET /api/notes/contradictions", s.requireUserOrToken(s.handleNoteContradictions))
	s.mux.HandleFunc("GET /api/notes/resolve", s.requireUserOrToken(s.emptyInDemo(s.handleResolveNoteTarget, map[string]any{"targets": []any{}, "demo": true})))

	// ITC Phase 1B: read-only shadow series (cookie auth).
	s.mux.HandleFunc("GET /api/series", s.requireUser(s.handleSeriesList))
	s.mux.HandleFunc("GET /api/series/{id}/history", s.requireUser(s.handleSeriesHistory))
	// ITC W5-03 — company figures. Off in demo mode: the list names what is held and watched.
	s.mux.HandleFunc("GET /api/world", s.requireUser(s.handleWorld))
	s.mux.HandleFunc("GET /api/stock-facts", s.requireUser(s.emptyInDemo(s.handleStockFactsList, map[string]any{"tickers": []any{}, "demo": true})))
	s.mux.HandleFunc("GET /api/stock-facts/{ticker}", s.requireUser(s.denyInDemo(s.handleStockFacts)))
	// MSTR watch (Phase 4B): read-only view of mstr_watch/status.json.
	s.mux.HandleFunc("GET /api/mstr-watch", s.requireUser(s.handleMstrWatch))

	// Spec 7: diagnostics + provider health.
	s.mux.HandleFunc("GET /api/diagnostics", s.requireUserOrToken(s.handleDiagnostics))

	// Spec 12 D7: smart-input lookup. Cookie-only — the Edit modal is
	// browser-driven; no bot use case.
	s.mux.HandleFunc("GET /api/lookup/ticker", s.requireUser(s.handleLookupTicker))

	// Spec 9f: Sector Rotation Tracker. Cookie-or-token throughout.
	s.mux.HandleFunc("GET /api/sector-rotation/metrics", s.requireUserOrToken(s.handleSectorMetrics))
	s.mux.HandleFunc("GET /api/sector-rotation/sectors", s.requireUserOrToken(s.handleSectorUniverse))
	s.mux.HandleFunc("POST /api/sector-rotation/ordering", s.requireUser(s.handleSectorOrdering))
	s.mux.HandleFunc("DELETE /api/sector-rotation/ordering", s.requireUser(s.handleSectorOrderingReset))
	s.mux.HandleFunc("POST /api/sector-rotation/refresh", s.requireUserOrToken(s.handleSectorRefresh))
	s.mux.HandleFunc("GET /api/sector-rotation/digests", s.requireUserOrToken(s.handleSectorDigests))
	s.mux.HandleFunc("PUT /api/holdings/stocks/{id}/sector", s.requireUser(s.handleUpdateStockSector))
	s.mux.HandleFunc("PUT /api/holdings/stocks/{id}/sl-method", s.requireUser(s.handleUpdateStockSLMethod))
	// SC-35 Phase 3 — position_class lever + levels_source ownership toggle.
	s.mux.HandleFunc("PUT /api/holdings/stocks/{id}/position-class", s.requireUser(s.handleUpdateStockPositionClass))
	s.mux.HandleFunc("PUT /api/holdings/stocks/{id}/levels-source", s.requireUser(s.handleUpdateStockLevelsSource))

	// Spec 14: Per-holding theses.
	s.mux.HandleFunc("GET /api/holdings/{kind}/{id}/thesis", s.requireUser(s.handleGetHoldingThesis))
	s.mux.HandleFunc("GET /api/holdings/{kind}/{id}/commentary", s.requireUser(s.handleHoldingCommentary)) // FT-146 PR B
	s.mux.HandleFunc("GET /api/commentary", s.requireUser(s.handleCommentaryByTicker))                     // FT-149: the drawer
	s.mux.HandleFunc("GET /api/commentary/summary", s.requireUser(s.handleCommentarySummary))              // FT-149: the chips
	s.mux.HandleFunc("PUT /api/holdings/{kind}/{id}/thesis", s.requireUser(s.handlePutHoldingThesis))
	s.mux.HandleFunc("GET /api/holdings/{kind}/{id}/thesis/versions", s.requireUser(s.handleHoldingThesisVersions))
	s.mux.HandleFunc("PUT /api/holdings/{kind}/{id}/thesis/status", s.requireUser(s.handleHoldingThesisStatus))
	s.mux.HandleFunc("POST /api/holdings/{kind}/{id}/thesis/preview", s.requireUser(s.handleHoldingThesisPreview))

	// Spec 9e Phase 1: Crypto Indicators tab.
	s.mux.HandleFunc("GET /api/crypto-indicators", s.requireUser(s.handleListCryptoIndicators))
	s.mux.HandleFunc("GET /api/crypto-indicators/composite/latest", s.requireUser(s.handleCryptoIndicatorsComposite))
	s.mux.HandleFunc("POST /api/crypto-indicators/refresh", s.requireUser(s.handleRefreshCryptoIndicators))
	// v1.12 — Phase 2 visual upgrade: chart data feeds.
	s.mux.HandleFunc("GET /api/crypto-indicators/btc-history", s.requireUser(s.handleCryptoIndicatorsBTCHistory))
	s.mux.HandleFunc("GET /api/crypto-indicators/composite/history", s.requireUser(s.handleCryptoIndicatorsCompositeHistory))
	// v1.14 — ETF flow daily bar chart in universal bucket.
	s.mux.HandleFunc("GET /api/crypto-indicators/etf-flow/history", s.requireUser(s.handleCryptoIndicatorsETFFlowHistory))
	// v1.20 — one-shot historical backfill from FRED + alt.me + local BTC + Farside.
	s.mux.HandleFunc("POST /api/crypto-indicators/backfill", s.requireUser(s.handleCryptoIndicatorsBackfill))

	// Spec 9k Phase A + B — Political & Insider Signal endpoints.
	s.mux.HandleFunc("GET /api/signals", s.requireUser(s.handleListSignals))
	s.mux.HandleFunc("POST /api/signals/{id}/ack", s.requireUser(s.handleAckSignal))
	s.mux.HandleFunc("POST /api/signals/refresh-insiders", s.requireUser(s.handleRefreshInsiders))
	s.mux.HandleFunc("POST /api/signals/refresh-congress", s.requireUser(s.handleRefreshCongress))
	// v1.21C — OGE Form 278e manual upload.
	s.mux.HandleFunc("POST /api/signals/upload-oge", s.requireUser(s.handleUploadOGE))
	s.mux.HandleFunc("POST /api/signals/refresh-eo", s.requireUser(s.handleRefreshEO))
	s.mux.HandleFunc("POST /api/signals/refresh-committees", s.requireUser(s.handleRefreshCommittees))
	s.mux.HandleFunc("GET /api/signals/universe", s.requireUser(s.handleSignalsUniverse))
	// SC-24 — Named Political-Figure Tracker: OGE Form 278-T periodic
	// transaction upload + named watchlist + EO-coincidence cross-link.
	s.mux.HandleFunc("POST /api/signals/upload-278t", s.requireUser(s.handleUpload278T))
	s.mux.HandleFunc("POST /api/signals/refresh-278t-eo-link", s.requireUser(s.handleRefresh278TEOLink))
	s.mux.HandleFunc("GET /api/signals/tracked-individuals", s.requireUser(s.handleListTrackedIndividuals))
	s.mux.HandleFunc("POST /api/signals/tracked-individuals", s.requireUser(s.handleAddTrackedIndividual))
	// SC-23 — 13F institutional tracker: fund-CIK watchlist + quarterly EDGAR pull.
	s.mux.HandleFunc("GET /api/signals/tracked-funds", s.requireUser(s.handleListTrackedFunds))
	s.mux.HandleFunc("POST /api/signals/tracked-funds", s.requireUser(s.handleAddTrackedFund))
	s.mux.HandleFunc("POST /api/signals/tracked-funds/remove", s.requireUser(s.handleRemoveTrackedFund))
	s.mux.HandleFunc("GET /api/signals/fund-13f-diffs", s.requireUser(s.handleListFund13FDiffs))
	s.mux.HandleFunc("POST /api/signals/refresh-13f", s.requireUser(s.handleRefresh13F))
	s.mux.HandleFunc("GET /api/crypto-indicators/ism", s.requireUser(s.handleReadISM))
	s.mux.HandleFunc("POST /api/crypto-indicators/ism", s.requireUser(s.handleUploadISM))

	// Spec 15: Thesis Library (GitHub-backed).
	s.mux.HandleFunc("GET /api/theses", s.requireUser(s.handleListTheses))
	s.mux.HandleFunc("GET /api/theses/gaps", s.requireUser(s.emptyInDemo(s.handleThesesGaps, map[string]any{"gaps": []any{}})))
	s.mux.HandleFunc("GET /api/theses/{id}", s.requireUser(s.handleGetThesisLibrary))
	s.mux.HandleFunc("POST /api/theses/upload", s.requireUser(s.denyInDemo(s.handleUploadThesis)))
	s.mux.HandleFunc("POST /api/theses/scoring-log", s.requireUser(s.denyInDemo(s.handleUploadScoringLog)))
	s.mux.HandleFunc("POST /api/theses/sync", s.requireUser(s.denyInDemo(s.handleThesesSync)))
	s.mux.HandleFunc("GET /api/theses/health", s.requireUser(s.handleThesesHealth))
	s.mux.HandleFunc("GET /api/theses/{id}/revision-prompt", s.requireUser(s.handleThesisRevisionPrompt))

	// SC-36: AI Nexus tab (Visser replication layer).
	s.mux.HandleFunc("POST /api/nexus/upload", s.requireUser(s.handleUploadNexus))
	s.mux.HandleFunc("GET /api/nexus/universe", s.requireUser(s.handleNexusUniverse))
	s.mux.HandleFunc("GET /api/nexus/technical", s.requireUser(s.handleNexusTechnical))
	s.mux.HandleFunc("GET /api/nexus/exhaustion", s.requireUser(s.handleNexusExhaustion))
	s.mux.HandleFunc("GET /api/nexus/fundamentals", s.requireUser(s.handleNexusFundamentals))

	// Spec 9g: Scorecard Repository.
	s.mux.HandleFunc("GET /api/scorecards", s.requireUserOrToken(s.handleScorecardsList))
	s.mux.HandleFunc("GET /api/registry", s.requireUser(s.handleRegistry))                           // SC-28 Registry / Document-Control
	s.mux.HandleFunc("GET /api/nexus/entry-candidates", s.requireUser(s.handleNexusEntryCandidates)) // SC-39
	s.mux.HandleFunc("GET /api/calibration/theses", s.requireUser(s.handleCalibrationTheses))        // SC-38
	s.mux.HandleFunc("GET /api/transcripts/search", s.requireUser(s.handleTranscriptSearch))         // SC-52 P2
	s.mux.HandleFunc("GET /api/video-digest", s.requireUser(s.handleVideoDigestList))                // SC-43 P1
	s.mux.HandleFunc("POST /api/video-digest/ingest", s.requireUser(s.handleVideoDigestIngest))      // SC-43 P1
	s.mux.HandleFunc("GET /api/video-digest/{id}/frames", s.requireUser(s.handleVideoDigestFrames))  // SC-54 frame reads
	s.mux.HandleFunc("GET /api/video-frame/{id}", s.requireUser(s.handleVideoDigestFrameImage))      // SC-54 thumbnail
	s.mux.HandleFunc("GET /api/video-digest/{id}/items", s.requireUser(s.handleVideoDigestItems))    // SC-53 v5 items
	s.mux.HandleFunc("GET /api/scorecards/{code}", s.requireUserOrToken(s.handleScorecardGet))
	s.mux.HandleFunc("PUT /api/scorecards/{code}", s.requireUser(s.handleScorecardUpdate))
	s.mux.HandleFunc("POST /api/scorecards/preview", s.requireUser(s.handleScorecardPreview))
	s.mux.HandleFunc("GET /api/scorecards/{code}/versions", s.requireUserOrToken(s.handleScorecardVersions))
	s.mux.HandleFunc("PUT /api/scorecards/{code}/status", s.requireUser(s.handleScorecardStatus))
	// Spec 9l — Crypto Adapter Repository (D11)
	s.mux.HandleFunc("GET /api/crypto/adapters", s.requireUserOrToken(s.handleCryptoAdaptersList))
	s.mux.HandleFunc("GET /api/crypto/adapters/{slug}", s.requireUserOrToken(s.handleCryptoAdapterGet))
	s.mux.HandleFunc("PUT /api/crypto/adapters/{slug}", s.requireUser(s.handleCryptoAdapterUpdate))
	s.mux.HandleFunc("POST /api/crypto/adapters/preview", s.requireUser(s.handleCryptoAdapterPreview))
	s.mux.HandleFunc("GET /api/crypto/adapters/{slug}/versions", s.requireUserOrToken(s.handleCryptoAdapterVersions))
	s.mux.HandleFunc("GET /api/crypto/adapters/{slug}/versions/{ver}", s.requireUserOrToken(s.handleCryptoAdapterVersionGet))
	s.mux.HandleFunc("PUT /api/crypto/adapters/{slug}/status", s.requireUser(s.handleCryptoAdapterStatus))
	// Spec 9l — Crypto Theses cross-table + detail (D26/D27)
	s.mux.HandleFunc("GET /api/crypto/export.xlsx", s.requireUser(s.handleCryptoExportXLSX)) // SC-29
	s.mux.HandleFunc("GET /api/crypto/theses", s.requireUserOrToken(s.handleCryptoThesesList))
	s.mux.HandleFunc("GET /api/crypto/theses/drafts", s.requireUser(s.handleCryptoDraftsList))
	s.mux.HandleFunc("POST /api/crypto/theses", s.requireUser(s.handleCryptoThesisCreate))
	s.mux.HandleFunc("PUT /api/crypto/theses/{symbol}/{version}", s.requireUser(s.handleCryptoThesisUpdateDraft))
	s.mux.HandleFunc("POST /api/crypto/theses/{symbol}/{version}/lock", s.requireUser(s.handleCryptoThesisLock))
	s.mux.HandleFunc("POST /api/crypto/theses/{symbol}/{version}/acknowledge-cascade", s.requireUser(s.handleCryptoThesisAcknowledgeCascade))
	s.mux.HandleFunc("POST /api/crypto/theses/{symbol}/{version}/fork", s.requireUser(s.handleCryptoThesisFork))
	s.mux.HandleFunc("DELETE /api/crypto/theses/{symbol}/{version}", s.requireUser(s.handleCryptoThesisDelete))
	s.mux.HandleFunc("GET /api/crypto/theses/{symbol}/{version}", s.requireUserOrToken(s.handleCryptoThesisGet))
	s.mux.HandleFunc("GET /api/crypto/theses/{symbol}/{version}/events", s.requireUserOrToken(s.handleCryptoThesisEvents))
	// Spec 9l — Allocation Panel (v0.2 §C two-table design)
	s.mux.HandleFunc("GET /api/crypto/allocation", s.requireUserOrToken(s.handleCryptoAllocationGet))
	s.mux.HandleFunc("PUT /api/crypto/allocation", s.requireUser(s.handleCryptoAllocationPut))

	// Spec 9b D11: macro economics calendar (embedded JSON).
	s.mux.HandleFunc("GET /api/macro", s.requireUser(s.handleMacro))

	// Spec 6: per-user preferences (key/value). Token-or-cookie so the
	// FT bot can read/write the Sunday-nudge skip flag (Spec 9b D12).
	s.mux.HandleFunc("GET /api/preferences", s.requireUserOrToken(s.handleListPreferences))
	s.mux.HandleFunc("GET /api/preferences/{key}", s.requireUserOrToken(s.handleGetPreference))
	s.mux.HandleFunc("PUT /api/preferences/{key}", s.requireUserOrToken(s.handleSetPreference))

	// Spec 4: Watchlist + Framework Scoring — all require cookie auth.
	s.mux.HandleFunc("GET /api/watchlist", s.requireUser(s.emptyInDemo(s.handleListWatchlist, map[string]any{"watchlist": []any{}, "demo": true})))
	s.mux.HandleFunc("POST /api/watchlist", s.requireUser(s.handleCreateWatchlist))
	s.mux.HandleFunc("PUT /api/watchlist/{id}", s.requireUser(s.handleUpdateWatchlist))
	s.mux.HandleFunc("DELETE /api/watchlist/{id}", s.requireUser(s.handleSoftDeleteWatchlist))
	s.mux.HandleFunc("POST /api/watchlist/{id}/promote", s.requireUser(s.handlePromoteWatchlist))
	s.mux.HandleFunc("GET /api/frameworks", s.requireUser(s.handleListFrameworks))
	s.mux.HandleFunc("GET /api/frameworks/{id}", s.requireUser(s.handleGetFramework))
	s.mux.HandleFunc("GET /api/scores", s.requireUser(s.handleGetScores))
	s.mux.HandleFunc("POST /api/scores", s.requireUser(s.handleCreateScore))

	// Bot-facing endpoints — cookie OR bearer token. Designed for the OpenClaw
	// skill but curl-friendly for humans too.
	s.mux.HandleFunc("GET /api/bot/alerts", s.requireUserOrToken(s.handleBotAlerts))
	s.mux.HandleFunc("POST /api/bot/alerts/ack", s.requireUserOrToken(s.handleBotAlertsAck))
	s.mux.HandleFunc("GET /api/bot/holdings/summary", s.requireUserOrToken(s.handleBotSummary))
	s.mux.HandleFunc("GET /api/bot/holdings/movers", s.requireUserOrToken(s.handleBotMovers))
	// Refresh aliases under /api/bot/* so the skill's URLs are consistent.
	s.mux.HandleFunc("POST /api/bot/refresh", s.requireUserOrToken(s.handleRefresh))
	s.mux.HandleFunc("GET /api/bot/refresh-status", s.requireUserOrToken(s.handleRefreshStatus))

	// SC-41 — Claude â FT MCP connector (read-only). Gated by requireReadToken,
	// not requireUserOrToken â see middleware.go.
	s.mountMCP()

	// SC-41b — OAuth discovery, registration, authorize, token. Registered before the
	// SPA catch-all so /.well-known/* and /register never return HTML.
	if s.oauth != nil {
		s.oauth.Mount(s.mux)
	}

	// Static frontend (catch-all; must be registered last).
	s.mux.Handle("/", web.Handler())
}

// ----- request context ----------------------------------------------------

type ctxKey int

const (
	ctxUserID ctxKey = iota + 1
	ctxSessionToken
)

func userIDFromContext(ctx context.Context) (int64, bool) {
	v, ok := ctx.Value(ctxUserID).(int64)
	return v, ok
}

// ----- JSON helpers -------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// decodeJSON limits the body and returns 400 on parse errors.
func decodeJSON(r *http.Request, w http.ResponseWriter, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20) // 1 MiB
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid request body: %s", err.Error()))
		return false
	}
	return true
}

func pathID(r *http.Request) (int64, error) {
	raw := r.PathValue("id")
	if raw == "" {
		return 0, errors.New("missing id")
	}
	return strconv.ParseInt(raw, 10, 64)
}

func mapStoreError(w http.ResponseWriter, err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return true
	}
	slog.Error("store error", "err", err)
	writeError(w, http.StatusInternalServerError, "internal error")
	return true
}

// ----- health -------------------------------------------------------------

func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"time": time.Now().UTC().Format(time.RFC3339),
	})
}

// ----- shared types used by handlers --------------------------------------

type userResp struct {
	ID          int64  `json:"id"`
	Email       string `json:"email"`
	DisplayName string `json:"displayName,omitempty"`
}

func userToResp(u *domain.User) userResp {
	return userResp{ID: u.ID, Email: u.Email, DisplayName: u.DisplayName}
}

// ----- shared helpers used by handlers ------------------------------------

func stringNotBlank(s string) bool { return strings.TrimSpace(s) != "" }

// clientIP best-effort extracts the originating client IP. Honours Cloudflare's
// CF-Connecting-IP first, then X-Forwarded-For, then falls back to RemoteAddr.
func clientIP(r *http.Request) string {
	if fwd := r.Header.Get("CF-Connecting-IP"); fwd != "" {
		return fwd
	}
	if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
		if i := strings.Index(fwd, ","); i >= 0 {
			return strings.TrimSpace(fwd[:i])
		}
		return strings.TrimSpace(fwd)
	}
	return r.RemoteAddr
}
