/** Typed shapes of the API answers. See https://github.com/proxy-monster/docs. */

export type ProductId = "residential" | "unlimited" | "isp" | "datacenter" | "rotating_datacenter" | "ipv6" | "mobile";
export type Protocol = "http" | "https" | "socks5";
export type ListFormat = "host_port_user_pass" | "user_pass_at_host_port" | "url" | "host_port";
export type SessionType = "rotating" | "sticky";
export type ServiceStatus = "pending" | "provisioning" | "preparing" | "active" | "suspended" | "expired" | "cancelled" | "failed";

export interface Money {
  amount_cents: number;
  currency: "USD";
}

export interface Balance {
  available: Money;
}

export interface Account {
  id: string;
  email: string;
  name: string | null;
  created_at: string;
  balance: Money;
  reseller: Record<string, unknown>;
  token: Record<string, unknown>;
}

export interface Tier {
  min_quantity: number;
  unit_price: Money;
}

export interface Product {
  id: ProductId;
  name: string;
  unit: "gb" | "ip" | "thread" | "plan" | "speed";
  orderable: boolean;
  coming_soon: boolean;
  billing: "prepaid_traffic" | "monthly" | "fixed_term";
  quantity: { min: number; max: number } | null;
  tiers: Tier[];
  plans: { days: number; price: Money }[];
  speeds: { mbps: number; prices: { days: number; price: Money }[] }[];
  durations: { unit: string; values: number[] } | null;
  countries: string[] | null;
  /** Static ISP and dedicated datacenter: addresses in stock per country. 0 = sold out, null = open. */
  stock: Record<string, number | null> | null;
}

/** What an order or a quote needs, by product. See https://github.com/proxy-monster/docs/blob/main/docs/products.md */
export type OrderSpec =
  | { product: "residential"; gb: number }
  | { product: "unlimited"; mbps: number; days: 0 | 1 | 7 | 30 | 60 }
  | { product: "isp"; quantity: number; country: string; months?: number }
  | { product: "datacenter"; quantity: number; country?: string; months?: number }
  | { product: "rotating_datacenter"; days: 1 | 7 | 30 }
  | { product: "ipv6"; threads: number; months?: number };

export type QuoteRequest = OrderSpec & { promo_code?: string | null };

export type OrderRequest = QuoteRequest & {
  label?: string | null;
  external_ref?: string | null;
  auto_renew?: boolean;
  whitelist_ips?: string[];
};

export interface Quote {
  product: ProductId;
  quantity: number;
  unit: string;
  unit_price: Money;
  subtotal: Money;
  discount: Money;
  reseller_discount: Money;
  promo_discount: Money;
  total: Money;
  period_days: number | null;
  description: string;
  promo_code?: string | null;
  promo_error?: string | null;
  quoted_at: string;
}

export interface OrderItem {
  type: "new_service" | "renewal" | "traffic_top_up" | "balance_top_up" | "adjustment";
  description: string;
  quantity: number;
  amount: Money;
  service_id: string | null;
  label: string | null;
  external_ref: string | null;
}

export interface Order {
  id: string;
  number: number;
  status: string;
  fulfilment: string;
  error: Record<string, unknown> | null;
  subtotal: Money;
  discount: Money;
  total: Money;
  items: OrderItem[];
  created_at: string;
  paid_at: string | null;
}

export interface Traffic {
  purchased_bytes: number;
  used_bytes: number;
  remaining_bytes: number;
}

export interface ServiceAccess {
  host: string | null;
  ports: { http: number | null; socks5: number | null };
  username: string | null;
  /** A secret: never log it. */
  password: string | null;
  ip_allowlist: string[];
}

export interface Service {
  id: string;
  product: ProductId;
  status: ServiceStatus;
  label: string | null;
  external_ref: string | null;
  quantity: number;
  unit: string;
  country: string | null;
  auto_renew: boolean;
  starts_at: string | null;
  expires_at: string | null;
  created_at: string;
  traffic: Traffic | null;
  capabilities: Record<string, unknown>;
  error: Record<string, unknown> | null;
  access?: ServiceAccess | null;
}

export interface ProxyList {
  service_id: string;
  product: ProductId;
  format: ListFormat;
  protocol: Protocol;
  count: number;
  /** Proxy lines. They contain the password: treat them as secrets. */
  lines: string[];
  warnings: string[];
}

export interface ProxyListOptions {
  format?: ListFormat;
  protocol?: Protocol;
  /** Number of lines, for gateway products (sticky sessions get one id per line). */
  quantity?: number;
  country?: string;
  state?: string;
  city?: string;
  session?: SessionType;
  /** 1-1440. */
  session_minutes?: number;
}

export interface UsageRow {
  service_id: string;
  product: ProductId;
  day: string;
  bytes: number;
  requests: number;
}

export interface Usage {
  from: string;
  to: string;
  data: UsageRow[];
}

export interface Page<T> {
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
}
