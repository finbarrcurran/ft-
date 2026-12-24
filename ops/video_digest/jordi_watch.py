#!/usr/bin/env python3
"""Jordi watcher: three times a day, package any new Jordi Visser video and take it through
Drive -> FT digest and frame read -> 22v brain -> Telegram. Runs on Jarvis as curran
(jordi-watch.timer). Stdlib only. The weekly written report is NOT made here: it is asked for.

A run with nothing new makes no LLM call. Each new video is tried at most MAX_ATTEMPTS times.

Usage:
    jordi_watch.py             one pass
    jordi_watch.py --seed      mark every existing package as handled (first install)
"""
import argparse
import csv
import datetime as dt
import fcntl
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

HOME = Path.home()
PKG_ROOT = Path("/var/lib/video_digest/jordi")
BRAIN_ROOT = HOME / "data/22v"
BRAIN_DB = BRAIN_ROOT / "brain/brain.db"
FT_DB = "/var/lib/ft/ft.db"
STATE = HOME / ".local/state/jordi_watch/state.json"
PACKAGER = [str(HOME / ".venvs/video_digest/bin/python"), str(HOME / "scripts/video_digest/video_digest.py"),
            "--source", "jordi", "--captions-only"]     # captions not ready yet -> next run, not Whisper
DRIVE = "ftbridge:frames"
MAX_ATTEMPTS = 3
MAX_AGE_DAYS = 14          # never pick up an old package (a backfill must not spend money here)
DISCOVERY_ALERT_AT = 6     # consecutive failed fetch runs (two days) before a message
KEEP_BACKUPS = 2
PACKAGE_DIR = re.compile(r"^(\d{4}-\d{2}-\d{2})_([\w-]{11})$")

SEND = r"""
import sys, urllib.parse, urllib.request
env = dict(l.rstrip("\n").split("=", 1) for l in open("/etc/ft/env") if "=" in l and not l.startswith("#"))
tok, chat = (env.get(k, "").strip().strip('"') for k in ("FT_TELEGRAM_BOT_TOKEN", "FT_TELEGRAM_CHAT_ID"))
if not (tok and chat):
    sys.exit("telegram not configured")
data = urllib.parse.urlencode({"chat_id": chat, "text": sys.stdin.read()}).encode()
try:
    urllib.request.urlopen("https://api.telegram.org/bot%s/sendMessage" % tok, data, timeout=20)
except Exception as e:
    sys.exit("telegram send failed: " + type(e).__name__)   # never print the URL: it holds the token
"""


def log(msg):
    print(msg, flush=True)


def run(cmd, timeout=1800, stdin=None):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, input=stdin)
    if r.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd[:3])}... exit {r.returncode}: {(r.stderr or r.stdout).strip()[-400:]}")
    return r.stdout


def notify(msg):
    """Best effort. /etc/ft/env is root-only, so a small root python reads the two Telegram values."""
    try:
        run(["sudo", "-n", "python3", "-I", "-c", SEND], timeout=60, stdin=msg)
    except Exception as e:                                   # noqa: BLE001
        log(f"WARN: {e}")


def ft(*args):
    out = run(["sudo", "-n", "systemd-run", "--quiet", "--pipe", "--wait", "--uid=ft", "--gid=ft",
               "-p", "WorkingDirectory=/opt/ft", "-p", "EnvironmentFile=/etc/ft/env",
               "-E", f"FT_DB_PATH={FT_DB}", "/opt/ft/bin/ft", *args])
    log(out.strip())
    return out


def query(sql, *args, db=FT_DB):
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=30)
    try:
        return con.execute(sql, args).fetchone()
    finally:
        con.close()


def load_state():
    return json.loads(STATE.read_text())


def save_state(state):
    STATE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=1))
    tmp.replace(STATE)


def packages():
    """[(video_id, dir, meta)] for complete packages, oldest first."""
    out = []
    for d in sorted(PKG_ROOT.iterdir()):
        m = PACKAGE_DIR.match(d.name)
        if not m:
            continue
        try:
            meta = json.loads((d / "meta.json").read_text())
        except (OSError, ValueError):
            continue
        if meta.get("status") == "complete":
            out.append((m.group(2), d, meta))
    return out


def pending(pkgs, state, today):
    floor = (today - dt.timedelta(days=MAX_AGE_DAYS)).isoformat()
    out = []
    for vid, d, meta in pkgs:
        v = state["videos"].get(vid, {})
        if v.get("done") or v.get("attempts", 0) >= MAX_ATTEMPTS:
            continue
        if meta.get("published_at", "") >= floor and meta.get("extract", True):
            out.append((vid, d, meta))
    return out


def to_drive(pkg, meta):
    if not meta.get("frames"):
        return
    dest = f"{DRIVE}/{pkg.name}"
    run(["rclone", "copy", str(pkg / "frames"), dest])
    run(["rclone", "check", "--one-way", str(pkg / "frames"), dest])


def ft_steps(vid, date, v, save):
    """Digest, vote (newest only), items, frame read. Safe to repeat: stored work is not redone."""
    ft("transcripts", "sync", "--source", "jordi", "--from", date, "--to", date)
    if not query("select 1 from video_digests where video_id=?", vid):
        ft("video-digest-extract", "--source", "jordi", "--from", date, "--to", date,
           "--max-videos", "3", "--max-cost", "0.20")
        if not query("select 1 from video_digests where video_id=?", vid):
            raise RuntimeError("no digest after extract (budget, pause or extraction failure)")
        v["vote_due"] = True        # the FT sweep votes on its own digests; ours need it here
        save()
    newest = query("select video_id from video_digests where source='jordi' order by published_at desc, id desc limit 1")
    if v.get("vote_due") and newest and newest[0] == vid:
        ft("video-digest-vote", "--video-id", vid)
    v["vote_due"] = False
    save()
    for step in ("video-digest-items", "video-digest-frames"):
        out = ft(step, "--video-id", vid)
        if "| failed |" in out:                  # these two report failure in the line, exit 0
            raise RuntimeError(f"{step} failed: {out.strip()[-300:]}")
    return out.strip().split("|")


def brain_lines(text):
    """FT's stored transcript carries [Ns] markers; the brain takes one "[m:ss] text" line each."""
    parts = re.split(r"\[(\d+)s\]", text)
    lines = []
    for i in range(1, len(parts), 2):
        s, body = int(parts[i]), " ".join(parts[i + 1].split())
        if body:
            lines.append("[%d:%02d] %s\n" % (s // 60, s % 60, body))
    return "".join(lines) or " ".join(text.split()) + "\n"


def backup_brain(today):
    bak = BRAIN_DB.with_name(f"brain.db.bak-watch-{today.isoformat()}")
    if not bak.exists():
        tmp = bak.with_name(bak.name + ".tmp")
        src, dst = sqlite3.connect(f"file:{BRAIN_DB}?mode=ro", uri=True), sqlite3.connect(tmp)
        try:
            src.backup(dst)
        finally:
            src.close()
            dst.close()
        tmp.replace(bak)
    # only the watcher's own backups are pruned; hand-made ones are left alone
    for old in sorted(BRAIN_DB.parent.glob("brain.db.bak-watch-????-??-??"))[:-KEEP_BACKUPS]:
        old.unlink()


def to_brain(vid, today):
    rel = f"transcripts/youtube/yt_{vid}.txt"
    if query("select 1 from documents where path=?", rel, db=BRAIN_DB):
        return
    row = query("select title, published_at, text from video_transcripts where video_id=?", vid)
    if not row:
        raise RuntimeError("no stored transcript in FT")
    title, date, text = row
    backup_brain(today)
    (BRAIN_ROOT / rel).write_text(brain_lines(text), encoding="utf-8")
    index = BRAIN_ROOT / "transcripts/youtube_index.csv"
    with open(index, newline="", encoding="utf-8") as fh:
        listed = any(r.get("video_id") == vid for r in csv.DictReader(fh))
    if not listed:
        shutil.copy(index, index.with_name(index.name + ".bak-watch"))
        with open(index, "a", newline="", encoding="utf-8") as fh:
            csv.writer(fh).writerow([vid, "video-recap", date, title, f"https://www.youtube.com/watch?v={vid}", rel, "ok", "captions"])
    run(["python3", str(BRAIN_ROOT / "brain/scripts/build.py")], timeout=1800)
    if not query("select 1 from documents where path=?", rel, db=BRAIN_DB):
        raise RuntimeError("brain build ran but the transcript is not in it")


def process(vid, pkg, meta, state, today):
    v = state["videos"].setdefault(vid, {})

    def save():
        save_state(state)

    title = meta.get("title", vid)
    log(f"processing {vid} ({meta.get('published_at')}) {title}")
    try:
        to_drive(pkg, meta)                                  # Drive first, then FT reads the frames
        frames = ft_steps(vid, meta["published_at"], v, save)
        to_brain(vid, today)
    except Exception as e:                                   # noqa: BLE001
        v["attempts"] = v.get("attempts", 0) + 1
        v["error"] = str(e)[-500:]
        save()
        log(f"FAILED {vid} (attempt {v['attempts']}): {e}")
        if v["attempts"] in (1, MAX_ATTEMPTS):
            last = " Giving up: it needs a look." if v["attempts"] == MAX_ATTEMPTS else " Will retry."
            notify(f"Jordi watcher: problem with '{title}' ({meta.get('published_at')}).\n{v['error'][-300:]}\n{last}")
        return False
    v.update(done=True, finished=dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"))
    v.pop("error", None)
    save()
    read = " | ".join(p.strip() for p in frames[1:]).strip(" |")
    notify(f"New Jordi video processed ({meta.get('published_at')}):\n{title}\n{meta.get('url')}\n"
           f"{len(meta.get('frames', []))} frames on Drive (frames/{pkg.name}). Frame read: {read}.\n"
           "Digest and transcript are filed. Ask Claude for the written report.")
    return True


def fetch(state):
    """Run the packager. Its failures (captions not ready, YouTube trouble) are retried next run."""
    try:
        log(run(PACKAGER, timeout=3000).strip()[-1500:])
        state["fetch_failures"] = 0
    except Exception as e:                                   # noqa: BLE001
        state["fetch_failures"] = state.get("fetch_failures", 0) + 1
        log(f"WARN: fetch failed ({state['fetch_failures']} in a row): {e}")
        if state["fetch_failures"] == DISCOVERY_ALERT_AT:
            notify(f"Jordi watcher: the video fetch has failed {DISCOVERY_ALERT_AT} runs in a row.\n{str(e)[-300:]}")
    save_state(state)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seed", action="store_true", help="mark every existing package as handled, then exit")
    args = ap.parse_args()
    STATE.parent.mkdir(parents=True, exist_ok=True)
    lock = open(STATE.with_name("lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log("another run is in progress")
        return 0
    if args.seed:
        state = load_state() if STATE.exists() else {"videos": {}}
        for vid, _d, _m in packages():
            state["videos"].setdefault(vid, {"done": True, "seeded": True})
        save_state(state)
        log(f"seeded: {len(state['videos'])} video(s) marked handled")
        return 0
    if not STATE.exists():
        log(f"no state file ({STATE}): run --seed once first, so old videos are not reprocessed")
        return 2
    state = load_state()
    fetch(state)
    today = dt.date.today()
    todo = pending(packages(), state, today)
    log(f"{len(todo)} video(s) to process")
    ok = all([process(vid, d, meta, state, today) for vid, d, meta in todo])
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
