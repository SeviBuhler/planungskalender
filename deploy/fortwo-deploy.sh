#!/usr/bin/env bash
# Holt das neueste Build von ForTwo (Branch "deploy") und schaltet es atomar live.
# Läuft per systemd-Timer (fortwo-deploy.timer) als Benutzer fortwo-deploy.
# Der Webserver liefert /srv/fortwo/current aus; das ist ein Symlink auf releases/<commit>.
set -euo pipefail

REPO="${FORTWO_REPO:-https://github.com/SeviBuhler/planungskalender.git}"
BASE="${FORTWO_BASE:-/srv/fortwo}"
KEEP=5

cd "$BASE"
mkdir -p releases
[ -d checkout/.git ] || git clone -q --branch deploy --depth 1 "$REPO" checkout

git -C checkout fetch -q --depth 1 origin deploy
new=$(git -C checkout rev-parse FETCH_HEAD)
[ "$new" = "$(cat current.rev 2>/dev/null || true)" ] && exit 0

git -C checkout reset -q --hard FETCH_HEAD
rel="releases/$new"
rm -rf "$rel"
mkdir -p "$rel"
rsync -a --exclude .git checkout/ "$rel/"

# Gehashte Dateien der letzten 7 Tage behalten: offene Tabs mit der alten Version laden
# ihre Teile (z. B. die Login-Seite) sonst ins Leere
if [ -e current ]; then
  find -L current/ -maxdepth 1 -type f -regex '.*-[A-Z0-9]\{8\}\.\(js\|css\)' -mtime -7 -exec cp -np {} "$rel/" \;
fi

chmod -R a+rX "$rel"
ln -sfn "$rel" current.tmp
mv -Tf current.tmp current
echo "$new" > current.rev
echo "ForTwo $(cat "$rel/REVISION" 2>/dev/null || echo "$new") ist live"

# Alte Releases aufräumen
ls -1dt releases/*/ | tail -n +$((KEEP + 1)) | xargs -r rm -rf
git -C checkout reflog expire --expire=now --all
git -C checkout gc -q --prune=now
