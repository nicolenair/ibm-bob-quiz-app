# IBM Quiz

Real-time, Kahoot-style quiz. The host shows a QR code and the players scan it on their phones. Faster correct answers score more points (1000 down to 500 across the time limit). The UI uses the IBM Carbon dark theme with IBM Plex fonts.

## Run locally

```bash
npm install
npm start            # http://localhost:3000
npm test             # integration tests
npm run loadtest     # 400 simulated players (server must be running)
```

- Host: open `/host`, pick a quiz, create the game and show the lobby screen. It displays a QR code and a PIN.
- Players: scan the QR code, which opens `/play?pin=XXXXXX`, then enter a nickname. Manual PIN entry at `/play` also works.
- Quizzes: add JSON files to `quizzes/`, following `quizzes/sample.json`. They load without a restart.

For the QR code to work on phones, set `PUBLIC_URL` to an address they can reach. Without it the server uses the host's request URL, and `localhost` is useless to a phone.

## Deploy to EC2

**Instance:** `t3.micro` (2 vCPU, 1 GB) running Amazon Linux 2023. In a local 400-player test the Node process used about 97 MB of memory and about 2% of one core, with a p99 answer latency of about 3 ms. Use `t3.small` if you want more headroom. Run a single instance, because game state is held in memory.

**Security group:** allow inbound TCP 80 (and 443 if you add TLS) from `0.0.0.0/0`, and TCP 22 from your IP only. Don't expose port 3000.

**Steps:**

```bash
# from your machine
scp -r -i key.pem ./quiz-app ec2-user@<ip>:~/quiz-app

# on the instance
cd ~/quiz-app
sudo bash deploy/setup.sh http://<public-ip-or-domain>
```

This installs Node and Nginx, creates the `quiz` systemd service (`LimitNOFILE=65535`) and proxies port 80 to the app with websocket upgrade headers. Then open `http://<ip>/host`.

Operations:

```bash
journalctl -u quiz -f           # logs
sudo systemctl restart quiz     # restart (this ends any games in progress)
curl localhost/healthz          # health check
```

**HTTPS (recommended):** attach a domain, then run `sudo dnf install -y certbot python3-certbot-nginx && sudo certbot --nginx`. Set `PUBLIC_URL=https://your-domain` in `/etc/systemd/system/quiz.service` and run `sudo systemctl daemon-reload && sudo systemctl restart quiz`.

## Config

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | Listen port |
| `PUBLIC_URL` | request host | Base URL encoded in the QR code |
| `MAX_PLAYERS` | 600 | Players per game |
| `MAX_GAMES` | 50 | Concurrent games |

## Notes

- The server is authoritative for timing and scoring. Correct answers are never sent to players until the reveal.
- Players and hosts resume automatically after a reconnect or a page refresh.
- All state is in memory. A restart ends active games.

## Live instance

- Host screen: https://98-89-31-104.sslip.io/host
- Players: https://98-89-31-104.sslip.io/play