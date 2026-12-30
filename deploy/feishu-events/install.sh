#!/bin/bash
set -euo pipefail
set +x
umask 077
test "$(id -u)" = 0
cd "$(dirname "$0")"
base=/opt/kol-feishu-events
conf=/etc/kol-feishu-events
unit=kol-feishu-events.service
test ! -e "$base/current" || { echo "Already installed"; exit 1; }
test ! -e "$conf/credentials"
test ! -e "/etc/systemd/system/$unit"
read -rp 'New App ID: ' app </dev/tty
read -rsp 'New App Secret (hidden): ' secret </dev/tty
echo
[[ "$app" =~ ^cli_[a-zA-Z0-9]+$ && "$app" != cli_aaeaa82c54b81be2 && "$secret" =~ ^[a-zA-Z0-9_-]{16,128}$ ]] || { echo 'Check new app credentials'; exit 1; }
install -d -m 700 "$conf"
install -d -m 755 "$base" "$base/releases"
dest=$(mktemp -d "$base/releases/receiver-XXXXXXXX")
cp -R node_modules listener.cjs package*.json "$dest/"
chmod -R a+rX,go-w "$dest"
printf 'FEISHU_EVENTS_ID=%s\nFEISHU_EVENTS_SECRET=%s\n' "$app" "$secret" > "$conf/credentials"
unset secret
ln -s "$dest" "$base/current"
install -m 644 "$unit" "/etc/systemd/system/$unit"
systemctl daemon-reload
systemctl enable --now "$unit"
for i in {1..25}; do
  if journalctl -u "$unit" -n 10 -o cat --no-pager | grep -qx 'feishu-events: connected'; then echo CONNECTED; exit 0; fi
  sleep 1
done
echo 'Connection not confirmed'
journalctl -u "$unit" -n 10 -o cat --no-pager | grep '^feishu-events:' || true
