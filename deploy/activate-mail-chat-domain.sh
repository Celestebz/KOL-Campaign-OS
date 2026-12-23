#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run as root'; exit 1; }
stage=/home/codexdiag/mail-chat-domain-final
target=/etc/nginx/conf.d/kol-mail-chat-tls.conf
backup=/var/backups/kol-campaign-os/20261222-chat-mail-2c5dcf3
/usr/bin/openssl x509 -in /etc/letsencrypt/live/kol-mail-assistant/fullchain.pem -noout -checkhost mail-assistant.celestebz.top
install -d -m 0700 "$backup"
cp -p "$target" "$backup/nginx-tls-before-domain.conf"
install -m 0644 "$stage/kol-mail-chat-tls.nginx.example" "$target"
if ! /usr/sbin/nginx -t; then
  cp -p "$backup/nginx-tls-before-domain.conf" "$target"
  exit 1
fi
if ! /usr/bin/systemctl reload nginx; then
  cp -p "$backup/nginx-tls-before-domain.conf" "$target"
  /usr/sbin/nginx -t && /usr/bin/systemctl reload nginx
  exit 1
fi
status=$(/usr/bin/curl --silent --show-error --noproxy '*' --resolve mail-assistant.celestebz.top:443:127.0.0.1 --max-time 10 -o /dev/null -w '%{http_code}' -X POST https://mail-assistant.celestebz.top/mail-chat/health)
[[ "$status" == 401 ]] || { echo 'Unexpected unauthenticated API status'; exit 1; }
rm -f /etc/sudoers.d/codexdiag-deploy
/usr/sbin/visudo -c >/dev/null
echo 'MAIL_DOMAIN_ACTIVATED_TEMPORARY_SUDO_REMOVED'
