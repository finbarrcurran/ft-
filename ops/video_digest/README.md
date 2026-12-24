# ops/video_digest — Jarvis-side video package builder (SC-43 P0, SC-52 P3)

`video_digest.py`, `sources.yaml`, `run_weekly.sh` are what runs on Jarvis as `curran` from
`~curran/scripts/video_digest/` (the daily 05:25 Dublin `video-digest.timer`; Cowen cap 10 videos per ISO week). This directory is the version-controlled
copy; **installing a change is a manual copy** (`scp` to `~curran/scripts/video_digest/`), nothing deploys it.

SC-52 P3 added a range backfill (captions only, no frames):

```
~/.venvs/video_digest/bin/python ~/scripts/video_digest/video_digest.py --source jordi --from 2025-10-27 --no-frames --max-videos 25
~/.venvs/video_digest/bin/python ~/scripts/video_digest/video_digest.py --source cowen --from 2025-01-01 --transcripts-only --max-videos 100
```
`--transcripts-only` writes `meta.extract=false`: FT stores and indexes the transcript but its sweep never
spends LLM money on the package. `ft video-digest-extract --source cowen --flagship-only --newest-first --max-cost N`
digests those packages on request, with a hard ceiling. Video metadata is cached in
`/var/lib/video_digest/cache/<source>_infos.json` (a run resumes without asking YouTube again); a run stops at
once and reports if YouTube rate-limits.

## Jordi watcher (`jordi_watch.py`, `jordi-watch.timer`)

At 08:00, 15:00 and 21:00 Dublin: packages any new Jordi video (captions only; the 05:25 job keeps the Whisper
fallback), copies its frames to `ftbridge:frames/<package>/`, runs the FT digest, vote, items and frame read,
adds the transcript to the 22v brain and sends a Telegram message. Nothing new = no LLM call. The written
report is not automatic. State: `~/.local/state/jordi_watch/state.json` (delete a video's entry to redo it;
stored FT work is not paid for twice). A video is tried three times at most.

Install: copy `jordi_watch.py`, `video_digest.py`, `sources.yaml` to `~curran/scripts/video_digest/`, run
`jordi_watch.py --seed`, copy the two units to `/etc/systemd/system/`, then
`sudo systemctl daemon-reload && sudo systemctl enable --now jordi-watch.timer`.
