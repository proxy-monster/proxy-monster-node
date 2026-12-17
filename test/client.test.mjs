import assert from "node:assert/strict";
import { test } from "node:test";

import * as pm from "../dist/esm/index.js";

const KEY = "pm_live_test_not_a_real_key";

const ok = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
const err = (status, code, headers = {}) =>
  new Response(JSON.stringify({ error: { code, message: "nope", details: {}, request_id: "req_123" } }), { status, headers: { "content-type": "application/json", ...headers } });

function client(responses, opts = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return r;
  };
  const c = new pm.ProxyMonster({ apiKey: KEY, fetch, ...opts });
  const slept = [];
  c.sleep = async (ms) => void slept.push(ms);
  return { c, calls, slept };
}

const query = (url) => Object.fromEntries(new URL(url).searchParams);

test("requires an API key", () => {
  const saved = { a: process.env.PROXY_MONSTER_API_KEY, b: process.env.PM_TOKEN };
  delete process.env.PROXY_MONSTER_API_KEY;
  delete process.env.PM_TOKEN;
  try {
    assert.throws(() => new pm.ProxyMonster(), /No API key/);
  } finally {
    if (saved.a !== undefined) process.env.PROXY_MONSTER_API_KEY = saved.a;
    if (saved.b !== undefined) process.env.PM_TOKEN = saved.b;
  }
});

test("reads the key from PM_TOKEN and sends auth headers", async () => {
  process.env.PM_TOKEN = KEY;
  const calls = [];
  const c = new pm.ProxyMonster({ fetch: async (url, init) => (calls.push({ url, ...init }), ok({ available: { amount_cents: 1250, currency: "USD" } })) });
  delete process.env.PM_TOKEN;
  assert.equal((await c.balance()).available.amount_cents, 1250);
  assert.equal(calls[0].url, "https://dashboard.proxy.monster/api/v1/account/balance");
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, `Bearer ${KEY}`);
  assert.match(calls[0].headers["User-Agent"], /^proxy-monster-node\//);
});

test("quote posts the spec without an idempotency key", async () => {
  const { c, calls } = client([ok({ total: { amount_cents: 4000, currency: "USD" } })]);
  const q = await c.quote({ product: "isp", quantity: 20, country: "DE", months: 3 });
  assert.equal(q.total.amount_cents, 4000);
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, { product: "isp", quantity: 20, country: "DE", months: 3 });
  assert.equal(calls[0].headers["Idempotency-Key"], undefined);
});

test("createOrder retries with the same idempotency key", async () => {
  const { c, calls } = client([err(503, "action_unavailable"), err(409, "idempotency_in_progress"), ok({ id: "ord_1", items: [{ service_id: "svc_1" }] })]);
  const order = await c.createOrder({ product: "datacenter", quantity: 5, months: 1, country: "US" });
  assert.equal(order.items[0].service_id, "svc_1");
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map((x) => x.headers["Idempotency-Key"])).size, 1);
});

test("createOrder uses a given key", async () => {
  const { c, calls } = client([ok({ id: "ord_1" })]);
  await c.createOrder({ product: "residential", gb: 10 }, { idempotencyKey: "my-key-12345" });
  assert.equal(calls[0].headers["Idempotency-Key"], "my-key-12345");
});

test("insufficient balance is not retried", async () => {
  const { c, calls } = client([err(402, "insufficient_balance")]);
  await assert.rejects(c.createOrder({ product: "residential", gb: 10 }), (e) => {
    assert.ok(e instanceof pm.InsufficientBalanceError);
    assert.ok(e instanceof pm.APIError);
    assert.equal(e.code, "insufficient_balance");
    assert.equal(e.status, 402);
    assert.equal(e.requestId, "req_123");
    return true;
  });
  assert.equal(calls.length, 1);
});

test("429 honours Retry-After", async () => {
  const { c, slept } = client([err(429, "rate_limited", { "retry-after": "7" }), ok({ data: [] })]);
  assert.deepEqual(await c.products(), []);
  assert.deepEqual(slept, [7000]);
});

test("gives up after maxRetries", async () => {
  const { c, calls } = client([err(500, "internal_error"), err(500, "internal_error"), err(500, "internal_error")], { maxRetries: 2 });
  await assert.rejects(c.account(), pm.ServerError);
  assert.equal(calls.length, 3);
});

test("network failures become ConnectionError", async () => {
  const { c } = client([new TypeError("fetch failed"), new TypeError("fetch failed")], { maxRetries: 1 });
  await assert.rejects(c.balance(), pm.ConnectionError);
});

for (const [status, code, Cls] of [
  [401, "unauthorized", pm.AuthenticationError],
  [403, "insufficient_scope", pm.PermissionDeniedError],
  [404, "not_found", pm.NotFoundError],
  [400, "validation_error", pm.InvalidRequestError],
  [409, "out_of_stock", pm.ConflictError],
]) {
  test(`${status} raises ${Cls.name}`, async () => {
    const { c } = client([err(status, code)]);
    await assert.rejects(c.service("svc_1"), (e) => e instanceof Cls && e.code === code && e.name === Cls.name);
  });
}

test("non-JSON error bodies", async () => {
  const { c } = client([new Response("<html>bad gateway</html>", { status: 502 })], { maxRetries: 0 });
  await assert.rejects(c.balance(), (e) => e instanceof pm.ServerError && e.code === "http_502");
});

test("services follows pagination", async () => {
  const { c, calls } = client([ok({ data: [{ id: "a" }, { id: "b" }], has_more: true, next_cursor: "c2" }), ok({ data: [{ id: "c" }], has_more: false, next_cursor: null })]);
  const ids = [];
  for await (const s of c.services({ product: "residential" })) ids.push(s.id);
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(query(calls[0].url), { limit: "100", product: "residential" });
  assert.equal(query(calls[1].url).cursor, "c2");
});

test("locations lists orderable products", async () => {
  const { c } = client([
    ok({ data: [{ id: "isp", orderable: true, countries: ["US", "DE"] }, { id: "residential", orderable: true, countries: null }, { id: "mobile", orderable: false, countries: null }] }),
  ]);
  assert.deepEqual(await c.locations(), { isp: ["US", "DE"], residential: null });
});

test("proxyList query", async () => {
  const { c, calls } = client([ok({ lines: ["socks5://u:p@gw.proxy.monster:1081"], warnings: [] })]);
  const lines = await c.proxies("svc_1", { protocol: "socks5", country: "US", session: "sticky", session_minutes: 10, quantity: 1 });
  assert.deepEqual(lines, ["socks5://u:p@gw.proxy.monster:1081"]);
  assert.deepEqual(query(calls[0].url), { format: "url", protocol: "socks5", output: "json", country: "US", session: "sticky", session_minutes: "10", quantity: "1" });
});

test("proxy returns one URL from host:port:user:pass", async () => {
  const { c, calls } = client([ok({ lines: ["1.2.3.4:8000:user:pa:ss"], warnings: [] })]);
  assert.equal(await c.proxy("svc_1", { format: "host_port_user_pass" }), "http://user:pa%3Ass@1.2.3.4:8000");
  assert.equal(query(calls[0].url).quantity, "1");
});

test("usage query", async () => {
  const { c, calls } = client([ok({ from: "2026-12-01", to: "2026-12-17", data: [] })]);
  await c.usage({ from: "2026-12-01", to: "2026-12-17" });
  assert.deepEqual(query(calls[0].url), { from: "2026-12-01", to: "2026-12-17" });
});

test("ids are escaped", async () => {
  const { c, calls } = client([ok({ id: "x" })]);
  await c.service("../account");
  assert.ok(calls[0].url.endsWith("/services/..%2Faccount"));
});

test("the key is not exposed on the instance", () => {
  const { c } = client([]);
  assert.ok(!JSON.stringify(c).includes(KEY));
  assert.ok(!Object.values(c).includes(KEY));
});
