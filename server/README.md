# Server pieces

Code meant for the EC2 server (`/opt/aa-server`), kept here so it is reviewed and tested with
the app. The server itself (key proxy, PeerJS, TURN, admin) is not in this repository.

## Global AI cost (`usage.mjs`)

Adds up the cost of every AI call made through the key proxy, from every user, and serves the
totals at `GET /ai/usage`. The app's cost sheet shows them under **All Users**, next to this
device's own numbers. Until the route exists, the sheet says the server doesn't report it yet.

Wire it in where the proxy forwards `/ai/openrouter/…` (Node 18 or later, no packages):

```js
import { createUsage } from './usage.mjs'
const usage = createUsage() // reads OPENROUTER_API_KEY; stores totals in /var/lib/aa-server/usage.json

// 1. In the request handler, before the proxy routes:
if (req.url === '/ai/usage' || req.url.startsWith('/ai/usage?')) return usage.handle(req, res)

// 2. In the /ai/openrouter proxy, once the upstream answer is complete (for a streamed answer,
//    collect the chunks as they are passed on and call it at the end):
usage.record(requestJson, upstreamText)

// 3. On shutdown (optional; totals are saved every few seconds anyway):
process.on('SIGTERM', () => usage.flush().finally(() => process.exit(0)))
```

`record` takes the parsed request body (for the model name) and the raw answer text. Every
OpenRouter answer carries its cost, because the app asks for it (`usage: { include: true }`).

What `/ai/usage` returns: totals for today, the last 7 and 30 days and since it was set up;
cost per model for the last 30 days; cost per day; and what the OpenRouter key itself has
spent (fetched with the key, cached for a minute), which includes calls made before this was
set up. It never returns the key's label (it shows part of the key), prompts or addresses.

Options: `AA_USAGE_FILE` changes where the totals are kept. If Caddy or nginx sits in front,
`/ai/usage` must reach the same Node process as `/ai/openrouter`.

Check after deploying:

```bash
curl -s https://77-112-195-185.sslip.io/ai/usage | head -c 400
```

## Speech to text (`/ai/openrouter/audio/transcriptions`)

The app transcribes speech with OpenRouter's dedicated speech-to-text models (Grok STT 2.0,
then Gemini 3.5 Transcribe). The key proxy must pass this route through like
`/chat/completions`:

- `POST /ai/openrouter/audio/transcriptions` → `https://openrouter.ai/api/v1/audio/transcriptions`,
  with the key added. The body is JSON (`{ model, input_audio: { data, format: 'wav' }, language,
  temperature, keyterms }`), the audio base64 encoded: a command clip is about 100–300 KB, and the
  longest clip (holding the mic) is 20 s, about 850 KB, so allow bodies up to 2 MB.
- The answer is `{ text, usage: { seconds, cost } }`. `usage.record(requestJson, upstreamText)`
  counts it as it is (the model comes from the request, the cost from `usage.cost`).

Until the route is there, the proxy answers 404 and the app uses the chat model instead,
asking again every 10 minutes. Check after deploying (a 400 about the audio means the route
works; 404 means it doesn't):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://77-112-195-185.sslip.io/ai/openrouter/audio/transcriptions -H 'Content-Type: application/json' -H 'Origin: https://crazyblackstone.github.io' -d '{"model":"x-ai/grok-stt-2.0"}'
```

## Accounts (`accounts.mjs`)

Each user's boards, kept on the server so they can open them from any computer or phone. A
password is optional. The app's **Sign In** button uses it. Until the route exists, Caddy answers
404 without CORS headers, which the browser can't tell from a network failure, so signing in says
the accounts server can't be reached.

Wire it in next to the usage route (Node 18 or later, no packages):

```js
import { createAccounts } from './accounts.mjs'
const accounts = createAccounts() // stores accounts under /var/lib/aa-server/accounts

// In the request handler, before the other routes:
if (req.url === '/accounts' || req.url.startsWith('/accounts/')) return accounts.handle(req, res)
```

Routes (all JSON, CORS open to any origin; everything but register and sign-in needs
`Authorization: Bearer <token>`):

| Route | What it does |
| --- | --- |
| `POST /accounts/register` `{ name, password? }` | Creates the account; returns `{ token, name, hasPassword }`. 409 if the name is taken. |
| `POST /accounts/signin` `{ name, password? }` | Returns a new token. 404 no such account, 401 wrong or missing password, 429 too many tries. |
| `POST /accounts/signout` | Ends this device's token. |
| `GET /accounts/me` | Name, whether it has a password, board count and space used. |
| `POST /accounts/password` `{ password, current? }` | Adds, changes (needs `current`) or removes (`password: null`) the password. Signs out the account's other devices. |
| `GET /accounts/boards` | The board list (name, progress, last change, size). |
| `GET /accounts/boards/:id` | One board, gzip on the wire. |
| `PUT /accounts/boards/:id` `{ summary, project }` | Saves a board (the app gzips big ones). 409 if the account already has a newer copy. |
| `DELETE /accounts/boards/:id` | Deletes a board. |

What is stored, under one folder per account (`<name>/`): `account.json` (the name, the
password as an scrypt hash, sign-in tokens as SHA-256 hashes), `index.json` (the board list)
and `boards/<id>.json.gz`. Never the password or a token itself. Back up the folder with the
server's other data.

Limits (options of `createAccounts`): 200 boards and 500 MB per account, 25 MB per upload
(40 MB once unzipped), tokens expire after 180 days unused, 10 wrong passwords per name and 40
failed sign-ins per address in 15 minutes. `AA_ACCOUNTS_DIR` changes where accounts are kept.
If nginx sits in front, raise `client_max_body_size` (its default of 1 MB is too small for a
board); Caddy has no limit by default. With a proxy in front, sign-in limits per address use
the first `X-Forwarded-For` address.

Check after deploying (the first should answer 401, not 404):

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://77-112-195-185.sslip.io/accounts/boards
```

```bash
curl -s -X OPTIONS -D - -o /dev/null https://77-112-195-185.sslip.io/accounts/boards
```
