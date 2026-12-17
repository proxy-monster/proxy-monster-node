/** Base class for every error raised by this package. */
export class ProxyMonsterError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The API could not be reached (DNS, TCP, TLS or timeout), even after retries. */
export class ConnectionError extends ProxyMonsterError {}

export interface APIErrorInit {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
  requestId?: string | null;
  retryAfter?: number | null;
}

/**
 * The API answered with an error envelope. Use `code` in your logic (it is stable),
 * show `message` to people, and quote `requestId` when you contact support.
 */
export class APIError extends ProxyMonsterError {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  readonly requestId: string | null;
  readonly retryAfter: number | null;

  constructor(init: APIErrorInit) {
    super(`${init.status} ${init.code}: ${init.message}${init.requestId ? ` (request ${init.requestId})` : ""}`);
    this.status = init.status;
    this.code = init.code;
    this.details = init.details ?? {};
    this.requestId = init.requestId ?? null;
    this.retryAfter = init.retryAfter ?? null;
  }
}

/** 401: missing, unknown, revoked or expired API token. */
export class AuthenticationError extends APIError {}
/** 403: disabled account, token scope, IP allowlist or reseller access. */
export class PermissionDeniedError extends APIError {}
/** 404: the resource does not exist. */
export class NotFoundError extends APIError {}
/** 400 / 422: the request is invalid; retrying it unchanged will fail again. */
export class InvalidRequestError extends APIError {}
/** 402: the balance does not cover the order. Top up, then retry with the same idempotency key. */
export class InsufficientBalanceError extends APIError {}
/** 409: the current state does not allow the action (out_of_stock, service_preparing, ...). */
export class ConflictError extends APIError {}
/** 429: too many requests. `retryAfter` holds the wait in seconds. */
export class RateLimitError extends APIError {}
/** 5xx: something went wrong on the proxy.monster side. */
export class ServerError extends APIError {}

const BY_STATUS: Record<number, new (init: APIErrorInit) => APIError> = {
  400: InvalidRequestError,
  401: AuthenticationError,
  402: InsufficientBalanceError,
  403: PermissionDeniedError,
  404: NotFoundError,
  409: ConflictError,
  422: InvalidRequestError,
  429: RateLimitError,
};

export function errorFor(init: APIErrorInit): APIError {
  const Cls = BY_STATUS[init.status] ?? (init.status >= 500 ? ServerError : APIError);
  return new Cls(init);
}
