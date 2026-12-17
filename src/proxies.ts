/**
 * Build proxy URLs and plug them into HTTP clients, without any API call.
 *
 * Gateway rules (https://github.com/proxy-monster/docs/blob/main/docs/proxies/connection.md):
 * - residential: country and session go after the password (`pass_country-US_lifetime-10_session-a1b2c3d4`);
 * - rotating datacenter and IPv6: the session goes in the username (`user-session-a1b2c3d4`).
 *
 * Always take the host, port, username and password of your own service from the dashboard or from `client.service(id)`.
 */

import type { Protocol } from "./types.js";

export const DEFAULT_GATEWAY = "gw.proxy.monster";
export const RESIDENTIAL_PORTS: Record<Protocol, number> = { http: 1080, https: 1080, socks5: 1081 };

const SCHEMES: Record<Protocol, string> = { http: "http", https: "http", socks5: "socks5h" };

export interface ProxyUrlOptions {
  username: string;
  password: string;
  host?: string;
  port?: number;
  /** `http`, `https` (same gateway, TLS to the target) or `socks5` (written `socks5h://`, the proxy resolves names). */
  protocol?: Protocol;
  /** ISO 3166-1 alpha-2 code (`GB`, not `UK`). Residential only. */
  country?: string;
  /** Sticky session id, e.g. from `newSessionId()`. */
  session?: string;
  /** Minutes to keep the same IP (residential, 1-1440). */
  lifetime?: number;
  /** `residential` (suffixes after the password) or `username` (rotating datacenter and IPv6). */
  style?: "residential" | "username";
}

/** A random 8-character session id for sticky sessions. */
export function newSessionId(length = 8): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

/** Returns a proxy URL such as `http://user:pass_country-US@gw.proxy.monster:1080`. */
export function proxyUrl(o: ProxyUrlOptions): string {
  const protocol = o.protocol ?? "http";
  const style = o.style ?? "residential";
  if (!(protocol in SCHEMES)) throw new TypeError(`protocol must be http, https or socks5, not ${String(protocol)}`);
  if (o.country !== undefined && !/^[A-Za-z]{2}$/.test(o.country)) throw new TypeError("country must be an ISO 3166-1 alpha-2 code such as 'US' or 'GB'");
  if (o.lifetime !== undefined && !(Number.isInteger(o.lifetime) && o.lifetime >= 1 && o.lifetime <= 1440)) throw new RangeError("lifetime must be an integer between 1 and 1440 minutes");

  let user = o.username;
  let pass = o.password;
  let port = o.port;
  if (style === "residential") {
    if (o.country) pass += `_country-${o.country.toUpperCase()}`;
    if (o.lifetime) pass += `_lifetime-${o.lifetime}`;
    if (o.session) pass += `_session-${o.session}`;
    port ??= RESIDENTIAL_PORTS[protocol];
  } else if (style === "username") {
    if (o.country || o.lifetime) throw new TypeError("country and lifetime only apply to residential; use client.proxyList() for other products");
    if (o.session) user += `-session-${o.session}`;
    if (port === undefined) throw new TypeError("port is required for this product: take it from your service");
  } else {
    throw new TypeError("style must be 'residential' or 'username'");
  }
  return `${SCHEMES[protocol]}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${o.host ?? DEFAULT_GATEWAY}:${port}`;
}

/** Turns a proxy-list line (`host:port:user:pass`, `user:pass@host:port`, `host:port` or a URL) into a proxy URL. */
export function fromLine(line: string, protocol: Protocol = "http"): string {
  const l = line.trim();
  if (l.includes("://")) return l;
  const scheme = SCHEMES[protocol];
  if (!scheme) throw new TypeError("protocol must be http, https or socks5");
  const at = l.lastIndexOf("@");
  if (at >= 0) {
    const creds = l.slice(0, at);
    const i = creds.indexOf(":");
    const user = i >= 0 ? creds.slice(0, i) : creds;
    const pass = i >= 0 ? creds.slice(i + 1) : "";
    return `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${l.slice(at + 1)}`;
  }
  const parts = l.split(":");
  if (parts.length === 2) return `${scheme}://${l}`;
  if (parts.length >= 4) {
    const [host, port, user, ...rest] = parts;
    return `${scheme}://${encodeURIComponent(user!)}:${encodeURIComponent(rest.join(":"))}@${host}:${port}`;
  }
  throw new TypeError(`unrecognised proxy line: ${l}`);
}

function isSocks(url: string): boolean {
  return /^socks/i.test(url);
}

export interface AxiosProxyConfig {
  protocol: string;
  host: string;
  port: number;
  auth?: { username: string; password: string };
}

/**
 * The `proxy` option of axios (HTTP proxies only). For SOCKS5, use
 * `{ httpAgent: agent, httpsAgent: agent, proxy: false }` with `agent = await createAgent(url)`.
 */
export function forAxios(url: string): AxiosProxyConfig {
  if (isSocks(url)) throw new TypeError("axios' proxy option only supports HTTP proxies: use createAgent(url) as httpAgent/httpsAgent with proxy: false");
  const u = new URL(url);
  const cfg: AxiosProxyConfig = { protocol: u.protocol.replace(/:$/, ""), host: u.hostname, port: Number(u.port || (u.protocol === "https:" ? 443 : 80)) };
  if (u.username) cfg.auth = { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
  return cfg;
}

// Optional peer dependencies are imported lazily so that the SDK itself has no dependency.
const importOptional = (name: string): Promise<any> =>
  (import(name) as Promise<any>).catch((e: unknown) => {
    throw new Error(`This helper needs the "${name}" package: npm install ${name}`, { cause: e });
  });

/**
 * An undici `ProxyAgent` for `fetch(url, { dispatcher })` (Node's built-in fetch uses undici).
 * HTTP proxies only; needs `npm install undici`.
 */
export async function createUndiciDispatcher(url: string): Promise<any> {
  if (isSocks(url)) throw new TypeError("undici's ProxyAgent only supports HTTP proxies: use an http:// proxy URL");
  const { ProxyAgent } = await importOptional("undici");
  return new ProxyAgent(url);
}

/**
 * An `http.Agent` for node-fetch, axios (`httpAgent`/`httpsAgent`), got and the `https` module.
 * Needs `https-proxy-agent` (HTTP proxies) or `socks-proxy-agent` (SOCKS5).
 */
export async function createAgent(url: string): Promise<any> {
  if (isSocks(url)) {
    const { SocksProxyAgent } = await importOptional("socks-proxy-agent");
    return new SocksProxyAgent(url);
  }
  const { HttpsProxyAgent } = await importOptional("https-proxy-agent");
  return new HttpsProxyAgent(url);
}
