#!/usr/bin/env bash
# Bootstrap on a fresh Amazon Linux 2023 EC2 instance:
#   sudo bash deploy/setup.sh http://<public-ip-or-domain>
# Run it from the repo root after copying the project to the instance.
set -euo pipefail

PUBLIC_URL="${1:?usage: setup.sh <public url, e.g. http://1.2.3.4 or https://quiz.example.com>}"
APP_DIR=/opt/quiz-app

# npm ships as a separate package on Amazon Linux 2023.
dnf install -y nodejs20 nodejs20-npm nginx rsync

id quiz &>/dev/null || useradd --system --home "$APP_DIR" --shell /sbin/nologin quiz

mkdir -p "$APP_DIR"
rsync -a --delete --exclude node_modules --exclude .git ./ "$APP_DIR/"
chown -R quiz:quiz "$APP_DIR"
(cd "$APP_DIR" && sudo -u quiz npm ci --omit=dev)

sed "s|http://CHANGE_ME|${PUBLIC_URL}|" deploy/quiz.service > /etc/systemd/system/quiz.service
# quiz.conf declares default_server on :80, so it wins over the stock server block.
cp deploy/nginx.conf /etc/nginx/conf.d/quiz.conf

# Raise nginx's per-worker connection limit for hundreds of websockets.
grep -q worker_rlimit_nofile /etc/nginx/nginx.conf || sed -i '1i worker_rlimit_nofile 65535;' /etc/nginx/nginx.conf

nginx -t
systemctl daemon-reload
systemctl enable --now quiz nginx
systemctl restart nginx
echo "Deployed. Open ${PUBLIC_URL}/host to create a game."
