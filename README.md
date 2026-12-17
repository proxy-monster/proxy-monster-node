# proxy-monster (Node.js / TypeScript)

[![npm](https://img.shields.io/npm/v/proxy-monster.svg)](https://www.npmjs.com/package/proxy-monster)
[![CI](https://github.com/proxy-monster/proxy-monster-node/actions/workflows/ci.yml/badge.svg)](https://github.com/proxy-monster/proxy-monster-node/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Official Node.js and TypeScript client for the [proxy.monster](https://proxy.monster) API: rotating residential, static residential (ISP), dedicated and rotating datacenter, and rotating IPv6 proxies over HTTP(S) and SOCKS5.

- List products, live prices and countries, get exact quotes, place orders.
- Get ready proxy URLs (country, state, city, rotating or sticky sessions) and plug them into `fetch` (undici), axios, node-fetch or got.
- Read your balance, services and traffic usage.
- No runtime dependency, ESM and CommonJS, full TypeScript types, retries with back-off, idempotent purchases, typed errors. Node.js 20+.

Python: [`proxy-monster` on PyPI](https://github.com/proxy-monster/proxy-monster-python).

## Install

```bash
npm install proxy-monster
```

## Get an API key

Create an account on [dashboard.proxy.monster](https://dashboard.proxy.monster) (e-mail only, no ID check), top up your balance, then open **Developers → API tokens**. Tokens start with `pm_live_`.

```bash
export PROXY_MONSTER_API_KEY="pm_live_..."
```

The client also reads `PM_TOKEN`, the name used in the [API docs](https://github.com/proxy-monster/docs).

## Quick start

```ts
import { ProxyMonster } from "proxy-monster";
// const { ProxyMonster } = require("proxy-monster");

const pm = new ProxyMonster(); // or new ProxyMonster({ apiKey: "pm_live_..." })

const { available } = await pm.balance();
console.log(available.amount_cents / 100, "USD");

for (const p of await pm.products()) console.log(p.id, p.unit, p.tiers[0]?.unit_price);

console.log(await pm.locations("isp")); // { isp: ["US", "DE", ...] }

const quote = await pm.quote({ product: "residential", gb: 10 });
console.log(quote.total.amount_cents / 100, "USD");
```

## Use a proxy

`pm.proxy(serviceId, options)` asks the API for one proxy line with targeting applied and returns its URL.

```ts
const pm = new ProxyMonster();
let serviceId: string | undefined;
for await (const s of pm.services({ product: "residential", status: "active" })) { serviceId = s.id; break; }

const url = await pm.proxy(serviceId!, { country: "US" });                                     // rotating, US
const sticky = await pm.proxy(serviceId!, { country: "US", session: "sticky", session_minutes: 10 });
```

### fetch (Node's built-in fetch / undici)

```ts
import { createUndiciDispatcher } from "proxy-monster"; // npm install undici

const dispatcher = await createUndiciDispatcher(url);
const resp = await fetch("https://api.ipify.org", { dispatcher } as RequestInit);
console.log(await resp.text());
```

### axios

```ts
import axios from "axios";
import { forAxios, createAgent } from "proxy-monster";

await axios.get("https://api.ipify.org", { proxy: forAxios(url) });                   // HTTP proxy

const agent = await createAgent(socksUrl);                                            // SOCKS5: npm install socks-proxy-agent
await axios.get("https://api.ipify.org", { httpAgent: agent, httpsAgent: agent, proxy: false });
```

### node-fetch, got, https

```ts
import fetch from "node-fetch";
import { createAgent } from "proxy-monster"; // npm install https-proxy-agent (or socks-proxy-agent)

const agent = await createAgent(url);
console.log(await (await fetch("https://api.ipify.org", { agent })).text());
```

`undici`, `https-proxy-agent` and `socks-proxy-agent` are optional peer dependencies: install only the one you use. SOCKS5 URLs use `socks5h://` so the proxy resolves domain names.

### Many proxies at once

```ts
const lines = await pm.proxies(serviceId!, { country: "DE", session: "sticky", session_minutes: 30, quantity: 50 });
```

`pm.proxyList(...)` returns the full answer (`lines`, `warnings`, `count`) and accepts every format of the API: `url`, `host_port_user_pass`, `user_pass_at_host_port`, `host_port`.

### Build a URL yourself (no API call)

```ts
import { proxyUrl, newSessionId } from "proxy-monster";

proxyUrl({ username: "user", password: "pass", country: "US" });
// "http://user:pass_country-US@gw.proxy.monster:1080"

proxyUrl({ username: "user", password: "pass", protocol: "socks5", country: "GB", lifetime: 10, session: newSessionId() });
// "socks5h://user:pass_country-GB_lifetime-10_session-1a2b3c4d@gw.proxy.monster:1081"

proxyUrl({ username: "user", password: "pass", port: 7777, session: "abc", style: "username" }); // IPv6
// "http://user-session-abc:pass@gw.proxy.monster:7777"
```

Always take the host, ports, username and password of your own service from the dashboard or from `(await pm.service(id)).access`.

## Orders

Orders are paid from your balance and need a token with the `orders` scope. **They spend money.**

```ts
const spec = { product: "datacenter", quantity: 5, months: 1, country: "US" } as const;
console.log((await pm.quote(spec)).total);

const order = await pm.createOrder({ ...spec, label: "scraper-eu", external_ref: "SO-1042" });
const serviceId = order.items[0]?.service_id;
```

Each `createOrder` call sends a fresh `Idempotency-Key`, and the client's own retries reuse it: a network failure never charges twice. To retry later yourself, pass `{ idempotencyKey }` as the second argument.

## Services and usage

```ts
for await (const s of pm.services({ status: "active" })) console.log(s.id, s.product, s.expires_at, s.traffic);

const detail = await pm.service(serviceId);   // includes access: host, ports, username, password
const usage = await pm.usage({ from: "2026-12-01", to: "2026-12-17" });
for (const row of usage.data) console.log(row.day, row.service_id, row.bytes, row.requests);
```

## Errors

Every API error is an `APIError` with `status`, `code` (stable, use it in your logic), `message`, `details` and `requestId` (quote it to support).

| Class | When |
|---|---|
| `AuthenticationError` | 401: bad, revoked or expired token |
| `PermissionDeniedError` | 403: missing scope, IP not allowed, account disabled |
| `InvalidRequestError` | 400 / 422: invalid request |
| `InsufficientBalanceError` | 402: top up, then retry with the same idempotency key |
| `NotFoundError` | 404 |
| `ConflictError` | 409: `out_of_stock`, `service_preparing`, ... |
| `RateLimitError` | 429, after retries (`retryAfter` in seconds) |
| `ServerError` | 5xx, after retries |
| `ConnectionError` | network failure, after retries |

```ts
import { ConflictError, InsufficientBalanceError } from "proxy-monster";

try {
  await pm.createOrder({ product: "isp", quantity: 10, country: "DE", months: 1 });
} catch (e) {
  if (e instanceof InsufficientBalanceError) console.log("Top up at https://dashboard.proxy.monster");
  else if (e instanceof ConflictError) console.log(e.code, e.message);
  else throw e;
}
```

Network errors, 429 (honouring `Retry-After`), 5xx and `idempotency_in_progress` are retried `maxRetries` times (default 3) with exponential back-off.

## Configuration

```ts
new ProxyMonster({
  apiKey: "pm_live_...",
  baseUrl: "https://dashboard.proxy.monster/api/v1",
  timeout: 30_000,  // ms
  maxRetries: 3,
  fetch,            // any fetch-compatible function
});
```

`pm.request("GET", "/invoices", { query: { limit: 10 } })` calls any other endpoint of the [API reference](https://github.com/proxy-monster/docs/blob/main/docs/api-reference/README.md) with the same auth, retries and errors.

## Links

- Website and pricing: https://proxy.monster
- Developer docs (REST API, proxies, MCP): https://github.com/proxy-monster/docs
- MCP server for Claude, ChatGPT and Cursor: https://github.com/proxy-monster/mcp
- Python SDK: https://github.com/proxy-monster/proxy-monster-python
- Contact: contact@proxy.monster

## License

[MIT](LICENSE)
