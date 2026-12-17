import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { createAgent, forAxios, fromLine, newSessionId, proxyUrl } from "../dist/esm/index.js";

test("residential rotating", () => {
  assert.equal(proxyUrl({ username: "user", password: "pass", country: "us" }), "http://user:pass_country-US@gw.proxy.monster:1080");
});

test("residential sticky socks5", () => {
  assert.equal(
    proxyUrl({ username: "user", password: "pass", protocol: "socks5", country: "DE", lifetime: 10, session: "a1b2c3d4" }),
    "socks5h://user:pass_country-DE_lifetime-10_session-a1b2c3d4@gw.proxy.monster:1081",
  );
});

test("username style", () => {
  assert.equal(proxyUrl({ username: "user", password: "pass", port: 7777, session: "abc", style: "username" }), "http://user-session-abc:pass@gw.proxy.monster:7777");
  assert.throws(() => proxyUrl({ username: "u", password: "p", style: "username" }), /port/);
});

test("credentials are escaped", () => {
  assert.equal(proxyUrl({ username: "u@x", password: "p:w/d" }), "http://u%40x:p%3Aw%2Fd@gw.proxy.monster:1080");
});

test("validation", () => {
  assert.throws(() => proxyUrl({ username: "u", password: "p", country: "UK1" }));
  assert.throws(() => proxyUrl({ username: "u", password: "p", lifetime: 0 }));
  assert.throws(() => proxyUrl({ username: "u", password: "p", protocol: "ftp" }));
});

test("fromLine", () => {
  assert.equal(fromLine("1.2.3.4:8000:user:pass"), "http://user:pass@1.2.3.4:8000");
  assert.equal(fromLine("user:pass@1.2.3.4:8000"), "http://user:pass@1.2.3.4:8000");
  assert.equal(fromLine("1.2.3.4:8000"), "http://1.2.3.4:8000");
  assert.equal(fromLine("http://u:p@h:1"), "http://u:p@h:1");
  assert.equal(fromLine("h:1081:u:p", "socks5"), "socks5h://u:p@h:1081");
});

test("forAxios", () => {
  assert.deepEqual(forAxios("http://us%40r:p%3Aw@gw.proxy.monster:1080"), {
    protocol: "http",
    host: "gw.proxy.monster",
    port: 1080,
    auth: { username: "us@r", password: "p:w" },
  });
  assert.throws(() => forAxios("socks5h://u:p@h:1"), /createAgent/);
});

test("optional peers give a clear error when missing", async () => {
  await assert.rejects(createAgent("socks5h://u:p@h:1"), /socks-proxy-agent/);
});

test("session id", () => {
  const a = newSessionId();
  assert.match(a, /^[a-z0-9]{8}$/);
  assert.notEqual(a, newSessionId());
});

test("CommonJS build loads", () => {
  const require = createRequire(import.meta.url);
  const cjs = require("../dist/cjs/index.js");
  assert.equal(typeof cjs.ProxyMonster, "function");
  assert.equal(cjs.proxyUrl({ username: "u", password: "p" }), "http://u:p@gw.proxy.monster:1080");
});

test("VERSION matches package.json", async () => {
  const { VERSION } = await import("../dist/esm/index.js");
  const require = createRequire(import.meta.url);
  assert.equal(VERSION, require("../package.json").version);
});
