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
