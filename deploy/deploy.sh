#!/usr/bin/env bash
#
# FT deploy script. Pulls latest main, rebuilds, installs binary, restarts.
#
# Usage:
#
#     /opt/ft/bin/deploy.sh
#
# Auto-elevates to root via sudo if needed. Internally shells out to the
# `ft` user for git-pull and build so ownership stays correct in /opt/ft/src.
# Requires the invoking user to have passwordless sudo (configured during
# project setup).

set -euo pipefail

if [[ $EUID -ne 0 ]]; then
    exec sudo "$0" "$@"
fi

SRC_DIR=/opt/ft/src
BIN_DEST=/opt/ft/bin/ft
SERVICE=ft

if [[ ! -d "$SRC_DIR/.git" ]]; then
    echo "ERROR: $SRC_DIR is not a git checkout. See deploy/RUNBOOK.md." >&2
    exit 1
fi

echo "==> git pull (as ft)"
sudo -u ft -H git -C "$SRC_DIR" pull --ff-only

echo "==> build (as ft)"
sudo -u ft -H bash -c "cd '$SRC_DIR' && make build"

echo "==> install binary"
install -m 0755 "$SRC_DIR/bin/ft" "$BIN_DEST"
chown ft:ft "$BIN_DEST"

# If deploy/backup scripts or the cron file changed, sync them. Cheap; idempotent.
install -m 0755 "$SRC_DIR/deploy/deploy.sh"                 /opt/ft/bin/deploy.sh
install -m 0755 "$SRC_DIR/deploy/backup-db.sh"              /opt/ft/bin/backup-db.sh
install -m 0755 "$SRC_DIR/deploy/backup-jarvis-config.sh"   /opt/ft/bin/backup-jarvis-config.sh
chown ft:ft /opt/ft/bin/deploy.sh /opt/ft/bin/backup-db.sh /opt/ft/bin/backup-jarvis-config.sh

# The Drive spec mirror: ft-bridge-spec.timer runs the INSTALLED copy in /usr/local/sbin, not the repo copy, so
# a change to ops/bridge/ft-bridge-spec only takes effect once it is installed (a stale copy once re-uploaded the
# spec as one document over the two-part split). Install this one script; the rest of ops/bridge/ stays with
# ops/bridge/install.sh. The checks after the restart fail loudly if any installed copy differs from the repo.
install -m 0755 -o root -g root "$SRC_DIR/ops/bridge/ft-bridge-spec" /usr/local/sbin/ft-bridge-spec

# Cron entries (root-owned, mode 0644 per /etc/cron.d/ convention)
install -m 0644 -o root -g root "$SRC_DIR/deploy/ft-backup.cron" /etc/cron.d/ft-backup

echo "==> restart service"
systemctl restart "$SERVICE"

sleep 2
if curl -fsS --max-time 5 http://127.0.0.1:8081/healthz >/dev/null; then
    echo "==> ok — service responding on /healthz"
else
    echo "ERROR: /healthz did not respond after restart" >&2
    echo "Inspect: sudo journalctl -u ft -n 50" >&2
    exit 4
fi

# Installed copies must match the repo. ft-bridge-spec was just installed above; the other scripts the bridge
# timers run are installed only by ops/bridge/install.sh, so a difference means someone must run it.
drift=0
for f in ft-bridge-spec ft-bridge-library ft-bridge-snapshot ft-frames-archive; do
    if ! cmp -s "$SRC_DIR/ops/bridge/$f" "/usr/local/sbin/$f"; then
        echo "ERROR: /usr/local/sbin/$f differs from $SRC_DIR/ops/bridge/$f (or is missing)." >&2
        drift=1
    fi
done
if [[ $drift -ne 0 ]]; then
    echo "The service is deployed and healthy, but a bridge script on this host is out of date." >&2
    echo "Fix: sudo $SRC_DIR/ops/bridge/install.sh   (then re-run this script's check by hand with cmp)" >&2
    exit 5
fi
echo "==> bridge scripts in /usr/local/sbin match the repo"
