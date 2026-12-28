# Deploy

The systemd unit `fatsecret-voice-bot.service` runs `/opt/node26/bin/node`, so Node.js 26 must be installed there.

## Node.js 26 in /opt/node26

Official Linux x64 tarball (use `linux-arm64` on ARM):

```bash
cd /tmp
curl -fsSLO https://nodejs.org/dist/latest-v26.x/SHASUMS256.txt
file=$(awk '/linux-x64\.tar\.xz$/ { print $2 }' SHASUMS256.txt)
curl -fsSLO "https://nodejs.org/dist/latest-v26.x/$file"
grep " $file\$" SHASUMS256.txt | sha256sum -c -
mkdir -p /opt/node26
tar -xJf "$file" -C /opt/node26 --strip-components=1
/opt/node26/bin/node --version   # v26.x
```

## Application and dependencies

Copy the repository to `/opt/fatsecret-voice-bot`, create `.env` there (see `.env.example`), then install production dependencies with the Node 26 npm:

```bash
cd /opt/fatsecret-voice-bot
/opt/node26/bin/npm ci --omit=dev
```

## Service

```bash
install -m 644 deploy/fatsecret-voice-bot.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now fatsecret-voice-bot.service
```

The app lives in `/opt/fatsecret-voice-bot`; secrets are in `/opt/fatsecret-voice-bot/.env` (see `.env.example`).
