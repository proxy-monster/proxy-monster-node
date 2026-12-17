import { APIError, ConnectionError, ProxyMonsterError, errorFor } from "./errors.js";
import { fromLine } from "./proxies.js";
import type {
  Account,
  Balance,
  Order,
  OrderRequest,
  Page,
  Product,
  ProductId,
  ProxyList,
  ProxyListOptions,
  Quote,
  QuoteRequest,
  Service,
  ServiceStatus,
  Usage,
} from "./types.js";
import { VERSION } from "./version.js";

export const DEFAULT_BASE_URL = "https://dashboard.proxy.monster/api/v1";
const ENV_KEYS = ["PROXY_MONSTER_API_KEY", "PM_TOKEN"] as const;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

type FetchLike = (input: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export interface ClientOptions {
  /** A `pm_live_...` token. Defaults to `PROXY_MONSTER_API_KEY` or `PM_TOKEN`. */
  apiKey?: string;
  baseUrl?: string;
  /** Per-request timeout in milliseconds (default 30 000). */
  timeout?: number;
  /** Retries on network errors, 429 and 5xx with exponential back-off (default 3). */
  maxRetries?: number;
  /** Custom fetch (tests, proxies, other runtimes). Defaults to the global fetch. */
  fetch?: FetchLike;
  userAgent?: string;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  idempotencyKey?: string;
}

function env(name: string): string | undefined {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return p?.env?.[name] || undefined;
}

const sleepFor = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

/**
 * Client for https://dashboard.proxy.monster/api/v1.
 *
 * ```ts
 * import { ProxyMonster } from "proxy-monster";
 * const pm = new ProxyMonster(); // reads PROXY_MONSTER_API_KEY or PM_TOKEN
 * console.log((await pm.balance()).available.amount_cents);
 * ```
 */
export class ProxyMonster {
  readonly baseUrl: string;
  readonly timeout: number;
  readonly maxRetries: number;
  readonly #key: string;
  readonly #fetch: FetchLike;
  readonly #ua: string;
  /** @internal overridable in tests */
  sleep: (ms: number) => Promise<void> = sleepFor;

  constructor(options: ClientOptions = {}) {
    const key = options.apiKey ?? ENV_KEYS.map(env).find(Boolean);
    if (!key) {
      throw new ProxyMonsterError(
        "No API key: pass { apiKey } or set PROXY_MONSTER_API_KEY. Create one at https://dashboard.proxy.monster (Developers → API tokens).",
      );
    }
    const f = options.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
    if (!f) throw new ProxyMonsterError("No fetch available: use Node.js 20+ or pass { fetch }.");
    this.#key = key;
    this.#fetch = f;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeout = options.timeout ?? 30_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.#ua = options.userAgent ?? `proxy-monster-node/${VERSION}`;
  }

  // ── plumbing ──────────────────────────────────────────────────────────────

  /** Calls any endpoint and returns the decoded JSON (or text for non-JSON answers). */
  async request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    let url = this.baseUrl + path;
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null) qs.set(k, String(v));
    if ([...qs].length) url += `?${qs}`;

    const headers: Record<string, string> = { Authorization: `Bearer ${this.#key}`, Accept: "application/json" };
    // Browsers refuse to set User-Agent; send it only where it is allowed.
    if (typeof (globalThis as { window?: unknown }).window === "undefined") headers["User-Agent"] = this.#ua;
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers["Content-Type"] = "application/json";
    }
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;

    for (let attempt = 0; ; attempt++) {
      let resp: Response;
      try {
        resp = await this.#fetch(url, { method, headers, body, signal: AbortSignal.timeout(this.timeout) });
      } catch (e) {
        if (attempt < this.maxRetries) {
          await this.sleep(backoff(attempt, null));
          continue;
        }
        throw new ConnectionError(`Could not reach ${this.baseUrl}: ${(e as Error)?.message ?? e}`, { cause: e });
      }
      if (resp.ok) return (await decode(resp)) as T;
      const err = await toError(resp);
      const retryable = RETRY_STATUSES.has(resp.status) || err.code === "idempotency_in_progress";
      if (retryable && attempt < this.maxRetries) {
        await this.sleep(backoff(attempt, err.retryAfter));
        continue;
      }
      throw err;
    }
  }

  async *#paginate<T>(path: string, query: Record<string, string | number | undefined>): AsyncGenerator<T> {
    const q: Record<string, string | number | undefined> = { ...query };
    for (;;) {
      const page = await this.request<Page<T>>("GET", path, { query: q });
      yield* page.data;
      if (!page.has_more || !page.next_cursor) return;
      q.cursor = page.next_cursor;
    }
  }

  // ── account ───────────────────────────────────────────────────────────────

  /** The account behind the token: e-mail, balance, reseller status and token scopes. */
  account(): Promise<Account> {
    return this.request("GET", "/account");
  }

  /** `{ available: { amount_cents: 1250, currency: "USD" } }` */
  balance(): Promise<Balance> {
    return this.request("GET", "/account/balance");
  }

  // ── catalogue ─────────────────────────────────────────────────────────────

  /** Every product with live prices, volume tiers, durations, countries and stock. */
  async products(): Promise<Product[]> {
    return (await this.request<{ data: Product[] }>("GET", "/products")).data;
  }

  product(id: ProductId): Promise<Product> {
    return this.request("GET", `/products/${enc(id)}`);
  }

  /** Countries you can pick at order time, per orderable product (`null` = no country choice). */
  async locations(product?: ProductId): Promise<Partial<Record<ProductId, string[] | null>>> {
    const items = product ? [await this.product(product)] : await this.products();
    return Object.fromEntries(items.filter((p) => p.orderable).map((p) => [p.id, p.countries]));
  }

  /**
   * Prices an order exactly as it would be charged, without buying anything.
   * ```ts
   * await pm.quote({ product: "residential", gb: 10 });
   * await pm.quote({ product: "isp", quantity: 20, country: "DE", months: 3 });
   * ```
   */
  quote(spec: QuoteRequest): Promise<Quote> {
    return this.request("POST", "/quotes", { body: spec });
  }

  // ── orders ────────────────────────────────────────────────────────────────

  /**
   * Buys from the balance (token scope `orders`). **This spends money.**
   * A fresh Idempotency-Key is generated unless you pass one; retries reuse it, so a network failure never charges twice.
   */
  createOrder(spec: OrderRequest, opts: { idempotencyKey?: string } = {}): Promise<Order> {
    return this.request("POST", "/orders", { body: spec, idempotencyKey: opts.idempotencyKey ?? globalThis.crypto.randomUUID() });
  }

  order(id: string): Promise<Order> {
    return this.request("GET", `/orders/${enc(id)}`);
  }

  /** Every order (follows pagination): `for await (const o of pm.orders()) ...` */
  orders(opts: { limit?: number } = {}): AsyncGenerator<Order> {
    return this.#paginate("/orders", { limit: opts.limit ?? 100 });
  }

  // ── services ──────────────────────────────────────────────────────────────

  /** Every service (follows pagination): `for await (const s of pm.services({ status: "active" })) ...` */
  services(filter: { product?: ProductId; status?: ServiceStatus; external_ref?: string; limit?: number } = {}): AsyncGenerator<Service> {
    return this.#paginate("/services", { limit: filter.limit ?? 100, product: filter.product, status: filter.status, external_ref: filter.external_ref });
  }

  /** One service with its `access` (host, ports, username, password, allowed IPs). The password is a secret. */
  service(id: string): Promise<Service> {
    return this.request("GET", `/services/${enc(id)}`);
  }

  /** Renews a service from the balance (scope `orders`). **This spends money.** */
  renew(id: string, period: { months?: number; days?: number } = {}, opts: { idempotencyKey?: string } = {}): Promise<Order> {
    return this.request("POST", `/services/${enc(id)}/renew`, { body: period, idempotencyKey: opts.idempotencyKey ?? globalThis.crypto.randomUUID() });
  }

  /**
   * Ready-to-use proxy lines with targeting and sessions applied by the API.
   * Gateway products accept country / state / city and sticky sessions; dedicated IPs return their own list.
   * Lines contain the password: treat them as secrets.
   */
  proxyList(id: string, opts: ProxyListOptions = {}): Promise<ProxyList> {
    return this.request("GET", `/services/${enc(id)}/proxy-list`, {
      query: { format: opts.format ?? "url", protocol: opts.protocol ?? "http", output: "json", ...withoutKeys(opts, ["format", "protocol"]) },
    });
  }

  /** Shortcut for `(await proxyList(id, opts)).lines`, as proxy URLs by default. */
  async proxies(id: string, opts: ProxyListOptions = {}): Promise<string[]> {
    return (await this.proxyList(id, opts)).lines;
  }

  /**
   * One proxy URL for a service.
   * ```ts
   * const url = await pm.proxy(serviceId, { country: "US", session: "sticky", session_minutes: 10 });
   * ```
   */
  async proxy(id: string, opts: Omit<ProxyListOptions, "quantity"> = {}): Promise<string> {
    const lines = await this.proxies(id, { ...opts, quantity: 1 });
    if (!lines[0]) throw new ProxyMonsterError(`Service ${id} returned no proxy line`);
    return fromLine(lines[0], opts.protocol ?? "http");
  }

  // ── usage ─────────────────────────────────────────────────────────────────

  /** Daily traffic (bytes and requests) per service. Dates are `YYYY-MM-DD` (UTC). */
  usage(opts: { from?: string; to?: string; service_id?: string } = {}): Promise<Usage> {
    return this.request("GET", "/usage", { query: opts });
  }

  serviceUsage(id: string, opts: { from?: string; to?: string } = {}): Promise<Record<string, unknown>> {
    return this.request("GET", `/services/${enc(id)}/usage`, { query: opts });
  }
}

function withoutKeys<T extends object>(o: T, keys: string[]): Record<string, string | number | undefined> {
  return Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k))) as Record<string, string | number | undefined>;
}

function backoff(attempt: number, retryAfter: number | null): number {
  if (retryAfter !== null) return Math.min(Math.max(retryAfter, 0), 60) * 1000;
  return Math.min(500 * 2 ** attempt, 8000) + Math.random() * 250;
}

async function decode(resp: Response): Promise<unknown> {
  const text = await resp.text();
  if (!text) return null;
  const ctype = resp.headers.get("content-type") ?? "";
  if (ctype.includes("json") || text.startsWith("{") || text.startsWith("[")) return JSON.parse(text);
  return text;
}

async function toError(resp: Response): Promise<APIError> {
  const text = await resp.text().catch(() => "");
  let e: { code?: string; message?: string; details?: Record<string, unknown>; request_id?: string } = {};
  try {
    e = (JSON.parse(text) as { error?: typeof e }).error ?? {};
  } catch {
    e = {};
  }
  const ra = resp.headers.get("retry-after");
  const retryAfter = ra !== null && ra !== "" && !Number.isNaN(Number(ra)) ? Number(ra) : null;
  return errorFor({
    status: resp.status,
    code: e.code ?? `http_${resp.status}`,
    message: e.message ?? (text.slice(0, 200) || resp.statusText || "HTTP error"),
    details: e.details,
    requestId: e.request_id ?? resp.headers.get("request-id"),
    retryAfter,
  });
}
