# fatsecret-voice-bot

Telegram bot for one FatSecret diary. Send a voice note, text, a photo, or a
photo together with a caption, a follow-up text, or a voice note. Gemini reads
all of that in one call, the bot searches FatSecret (Russian region first),
picks a metric portion, and writes the diary row.

User-facing replies are Russian.

## Flow

```
photo / text / voice (grouped when they belong together)
        │
        ▼
Gemini extract → Russian query, English query, brand, grams, optional meal
        │
        ▼
FatSecret foods.search  region=RU language=ru
        │  Russian query, then English query in the same region
        │  US only if RU returned nothing (or the key rejected the region)
        ▼
rank (named brand, otherwise generic) → Gemini picks a food_id
        │
        ▼
food.get.v4 (same region) → gram serving, or ml if that is all the food has
        │
        ▼
food_entry.create → reply with kcal and protein / fat / carbs
```

A photo with no caption waits about 8 seconds for a text or voice message.
A caption, or a Telegram album, waits about 1–1.5 seconds. A reply to the
photo joins it even after that quiet window, until the bundle is sent. Text
or voice with no open photo is logged immediately.

`отмена` or `/undo` deletes the last rows. A reply to the bot's message
replaces them. A reply to the photo within 15 minutes is recognized again
with that image. Details and the 1.0 weaknesses are in [docs/flow.md](docs/flow.md).

## Setup

Node.js **26** (Active LTS). TypeScript runs as plain `node file.ts`; there is
no compile step. `.env` is loaded with `--env-file`.

```bash
nvm install 26
npm install
cp .env.example .env
```

Fill in `.env`:

| Variable | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | From [@BotFather](https://t.me/BotFather). |
| `TELEGRAM_ALLOWED_USER_IDS` | Comma-separated numeric Telegram ids. `/id` prints yours while the list is empty. Everyone else gets «Доступ запрещён». |
| `GEMINI_API_KEY` | From [Google AI Studio](https://aistudio.google.com/apikey). |
| `GEMINI_MODELS` | Optional. Up to three models, comma-separated. Default `gemini-4-hydrogen,gemini-3.8-flash,gemini-3.5-flash-lite`. |
| `FATSECRET_CONSUMER_KEY` / `FATSECRET_CONSUMER_SECRET` | From the app on [platform.fatsecret.com](https://platform.fatsecret.com). |
| `FATSECRET_ACCESS_TOKEN` / `FATSECRET_ACCESS_TOKEN_SECRET` | From the one-time OAuth step below. |
| `FATSECRET_REGION` / `FATSECRET_LANGUAGE` | Default `RU` / `ru`. Omitting region on the API is the US database. |
| `FATSECRET_FALLBACK_REGION` / `FATSECRET_FALLBACK_LANGUAGE` | Default `US` / `en`, used only when the preferred region returns nothing. |
| `TIMEZONE` | IANA zone for the diary date and the clock meal. Default `Europe/Moscow`. |

`region` and `language` are a Premier localization feature. Enable Russia on
the FatSecret application or search falls back to the US database and the
process log says so (API error 208).

### One-time FatSecret login

Diary writes need a 3-legged OAuth 1.0a user token:

```bash
npm run fatsecret:auth
```

Open the URL, approve access, paste the PIN. Put the printed
`FATSECRET_ACCESS_TOKEN` and `FATSECRET_ACCESS_TOKEN_SECRET` in `.env`.
The token lasts until you revoke it.

The bootstrap host is `authentication.fatsecret.com`. The older
`www.fatsecret.com/oauth/*` host sits behind a Cloudflare challenge and blocks
non-browser clients.

### Run

```bash
npm test
npm run typecheck
npm run dev      # node --watch
npm start
```

## Deploy

GitHub Actions (`.github/workflows/deploy.yml`) deploys pushes to `main` over
SSH: `git reset --hard origin/main`, `npm ci --omit=dev`,
`systemctl restart fatsecret-voice-bot.service`. The script uses `node` and
`npm` already on the server PATH. It stops before fetching if `node` is missing
or older than 26.

### One-time Node.js 26 (Ubuntu or Debian)

Install once, as root. NodeSource's `nodejs` package includes npm. Do not also
install the distro `npm` package.

```bash
sudo apt update && sudo apt install -y ca-certificates curl gnupg
curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash -
sudo apt install -y nodejs
node -v   # v26.x
npm -v
```

`/usr/bin/node` is what deploy and the service should run. If
`fatsecret-voice-bot.service` still starts a binary under `/root/.nvm`, point
`ExecStart` at `/usr/bin/node`, then `sudo systemctl daemon-reload`.

Repository secrets: `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_PATH`.
The unit file stays on the server. The server needs outbound access to
`api.telegram.org`, `generativelanguage.googleapis.com`, and
`platform.fatsecret.com`.

What still needs the real keys to confirm: a Russian search actually returns
CIS products (Premier region RU enabled), a photo-plus-text message logs one
meal, and `/undo` removes that row from the diary.

## Limits

- Gram guesses without a stated weight are typical portions, not a scale.
- One FatSecret token means one diary. A second person needs their own token.
- If region RU is not enabled on the key, results are the US database.
