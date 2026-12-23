# FT spec archive — change log, part 09

Full, unedited change-log entries of the FT master spec, oldest first (this file only ever grows at the end; existing text is never edited — a correction goes in a new entry). Map of every version and pass to its file: INDEX.md.

>
> **Overhaul:** 2026-12-23 (194th pass) — **BTC cycle score on the MSTR watch (v1.166.0).** Scope addendum 2 section 9, decision 2. A small read-only block on Crypto Indicators > MSTR watch, beside funding health: score, zone on the rounded score, as-of date, price and on-chain groups at that date, the label "shadow, not validated", the lines "Low means cheap against history, not that the fall is over." and "The score is about Bitcoin only. It says nothing about MSTR's premium, dilution or preferred shares.", the addendum's explanation, and a link to the full card on Price & Risk. The front end reads `/api/series` through the Risk v2 card's own zone, stale and same-date code (`renderScoreBlock` in `web/risk-v2.js`); `GET /api/mstr-watch`, `status.json`, thresholds, funding label and Telegram alerts are unchanged. A stale input or a failed load shows "No score" and why, without group values, and funding health still shows. The roll-up and "Action on a red" lines moved into the funding column so they cannot be read as covering the score. Not built, deferred: timing table, trim prompts, dynamic DCA. The spec's sub-tab row still said the MSTR watch had no alerts; corrected (alerts since v1.160.0). No migration, endpoint, alert or tab. Supersedes v1.165.1.
>
> **Overhaul:** 2026-12-23 (195th pass) — **Members-only videos are skipped (v1.166.1).** `ops/video_digest/video_digest.py`: a members-only video now reports `skipped (members only)` instead of `failed`, so it no longer marks `video-digest.service` as failed; every other fetch error still does. Installed on Jarvis; no FT binary change. Supersedes v1.166.0.

<!-- END FT-spec-archive changelog-09 -->
