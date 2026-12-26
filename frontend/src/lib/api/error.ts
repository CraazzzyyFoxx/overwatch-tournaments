export interface ApiErrorDetail {
  msg: string;
  code: string;
  /** The answer/request key the rejection belongs to, when the server named one
   *  (`shared.domain.forms.validate.FieldError.field`). Absent on the many
   *  errors that belong to the whole request. */
  field?: string | null;
  /** What else the server said about it (`count`, `permission`): the values its translated sentence needs. */
  values?: Record<string, string | number | boolean | null>;
}

interface RequestFacts {
  method?: string;
  /** `X-Request-ID` of the answer: the gateway and every service log under it. */
  requestId?: string;
}

/**
 * No answer came: the browser is offline, the connection dropped, or our own deadline passed (`timedOut`). A write may
 * still have reached the server, so `method` says whether that is worth checking. Everything else about it is the error
 * that `fetch` threw.
 */
export class NetworkError extends TypeError {
  readonly method: string;
  readonly timedOut: boolean;

  constructor(method: string, { message, cause }: Error, timedOut = false) {
    super(message, { cause });
    this.method = method;
    this.timedOut = timedOut;
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly details: ApiErrorDetail[];
  readonly method?: string;
  readonly requestId?: string;
  /**
   * The parsed error body, verbatim.
   *
   * `details` is the flattened, human-facing view; the gateway also relays a
   * worker's structured detail keys (`fields`, `retry_after`) next to
   * `detail`/`code`, and only the caller that raised them knows their shape —
   * the quota gate reports `limit_name`/`limit`/`requested` that way.
   */
  readonly body: unknown;

  constructor(status: number, details: ApiErrorDetail[], body?: unknown, { method, requestId }: RequestFacts = {}) {
    const message = details.map((d) => d.msg).join("\n");
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
    this.body = body;
    this.method = method;
    this.requestId = requestId;
  }
}

/**
 * True when a thrown value represents "resource not found" — either an HTTP 404
 * or a business error whose code is `not_found`. Some backend lookups signal a
 * missing entity with 400 + code "not_found" (e.g. user-by-name), so a bare
 * `status === 404` check is not enough. Use to map to Next's notFound()/404
 * metadata instead of letting it bubble up as a 500.
 */
export function isNotFoundError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.details.some((d) => d.code === "not_found"))
  );
}

/**
 * True for the server's `division_grid_required` refusal (422): the workspace has no published grid with
 * tiers for the game the request is about, so nothing may silently balance or rank on another game's
 * ladder. Callers that surface such an error render `MissingGridNotice` instead of a raw message.
 */
export function isDivisionGridRequired(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 422 &&
    error.details.some(
      (detail) => detail.code === "division_grid_required" || detail.msg.startsWith("division_grid_required")
    )
  );
}

// ─── Parsing ──────────────────────────────────────────────────────────────────

const PYDANTIC_LOC_PREFIXES = ["body", "query", "path", "header", "cookie"];

/** Pydantic puts its error type before the message of every custom validator. */
const PYDANTIC_VALUE_ERROR = /^Value error, /;

/** Render a pydantic `loc` tuple into a readable field path (dropping the source prefix). */
function formatPydanticLoc(loc: unknown): string {
  if (!Array.isArray(loc)) return "";
  return loc
    .map((part) => String(part))
    .filter((part, index) => !(index === 0 && PYDANTIC_LOC_PREFIXES.includes(part)))
    .join(".");
}

/**
 * Normalize a single `detail` entry into one or more {msg, code, field}.
 *
 * Handles the backend shapes:
 *   - string                                   (wrapped HTTPException)
 *   - { msg: string, code, field? }            (business error)
 *   - { msg: [pydantic errors], code }         (422 validation – msg is an array)
 */
function normalizeDetailItem(item: unknown): ApiErrorDetail[] {
  if (typeof item === "string") {
    return [{ msg: item, code: "error" }];
  }

  if (item && typeof item === "object") {
    const { msg, message, code = "unknown", field: rawField, ...rest } = item as {
      msg?: unknown;
      message?: unknown;
      code?: string;
      field?: unknown;
    };
    const field = typeof rawField === "string" ? rawField : null;
    const rawMsg = msg ?? message;
    const scalars = Object.entries(rest).filter(([, value]) => value === null || typeof value !== "object");
    const values = scalars.length > 0 ? (Object.fromEntries(scalars) as ApiErrorDetail["values"]) : undefined;

    // 422: msg is the raw pydantic error array → expand into readable lines.
    if (Array.isArray(rawMsg)) {
      const lines = rawMsg.map((entry) => {
        const pe = (entry ?? {}) as { loc?: unknown; msg?: unknown };
        const loc = formatPydanticLoc(pe.loc);
        const peMsg = typeof pe.msg === "string" ? pe.msg.replace(PYDANTIC_VALUE_ERROR, "") : "Invalid value";
        return { msg: loc ? `${loc}: ${peMsg}` : peMsg, code, field: loc || field };
      });
      return lines.length > 0 ? lines : [{ msg: "Invalid input", code, field }];
    }

    if (typeof rawMsg === "string") {
      return [{ msg: rawMsg.replace(PYDANTIC_VALUE_ERROR, ""), code, field, values }];
    }

    return [{ msg: "Unknown error", code, field }];
  }

  return [{ msg: "Unknown error", code: "unknown" }];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The structured error entries a worker reported, wherever the transport put
 * them: the v1 gateway body spreads the envelope's `details` next to
 * `detail`/`code`, v2 nests the whole envelope under `error.details`.
 *
 * This is where an `ApiHTTPException([ApiExc(msg, code, field), …])` keeps its
 * per-item `code`/`field`. `detail` only carries the human texts joined into
 * one string, which no renderer can attach to an input.
 */
export function errorBodyFields(body: unknown): Record<string, unknown>[] {
  const root = asRecord(body);
  if (!root) return [];
  const candidates = [
    root.fields,
    asRecord(root.details)?.fields,
    asRecord(asRecord(root.error)?.details)?.fields,
    asRecord(root.detail)?.fields,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.map(asRecord).filter((entry): entry is Record<string, unknown> => !!entry);
    }
  }
  return [];
}

/**
 * What an error body says, item by item.
 *
 * Expected backend shapes (see backend/shared/core/errors.py & middleware.py,
 * and backend/shared/rpc/common.py::http_error for the RPC path):
 *   { "detail": "…", "code": "…", "fields": [{ "msg", "code", "field" }] }
 *                                                          – relayed RPC error
 *   { "detail": [{ "msg": "…", "code": "…" }] }            – business error
 *   { "detail": [{ "msg": [pydantic…], "code": "…" }] }    – 422 validation
 *   { "detail": ["some string"] } / { "detail": "string" } – wrapped HTTPException
 *   { "message": "some string" }                            – fallback
 */
function errorDetails(body: unknown): ApiErrorDetail[] {
  // Only entries that look like an error item: a `fields` key also exists on
  // unrelated bodies, and one without a `msg` says nothing a user can read.
  const fields = errorBodyFields(body).filter((entry) => typeof entry.msg === "string");
  const { detail, message, code } = (asRecord(body) ?? {}) as Record<string, unknown>;
  const raw = fields.length > 0 ? fields : (detail ?? message);

  if (typeof raw === "string") return [{ msg: raw, code: typeof code === "string" && code ? code : "error" }];
  const details = Array.isArray(raw) ? raw.flatMap(normalizeDetailItem) : [];
  return details.length > 0 ? details : [{ msg: "An error occurred", code: "unknown" }];
}

/** Parse a non-ok Response into an ApiError. `method`: a refused write is told apart from a failed read. */
export async function parseApiError(response: Response, method: string): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => undefined);
  return new ApiError(response.status, errorDetails(body), body, {
    method,
    requestId: response.headers.get("X-Request-ID") ?? undefined
  });
}

/**
 * A refusal that came as data, not as the answer to a request: what a background job kept, one file of a batch. `body`
 * is an error body like any other.
 */
export const storedRefusal = (body: unknown, status = 422) =>
  new ApiError(status, errorDetails(body), body, { method: "POST" });

// ─── Presentation helpers ──────────────────────────────────────────────────────

/** Fallback friendly messages keyed by machine error code. Server `msg` is preferred. */
const ERROR_CODE_MESSAGES: Record<string, string> = {
  Unknown: "Something went wrong. Please try again.",
  unknown: "Something went wrong. Please try again.",
  request_too_large: "The request is too large.",
  unprocessable_entity: "Some of the submitted values are invalid."
};

function friendlyMessage(detail: ApiErrorDetail): string {
  if (detail.msg && detail.msg !== detail.code) return detail.msg;
  return ERROR_CODE_MESSAGES[detail.code] ?? detail.msg ?? detail.code;
}

/**
 * The server's own words for any thrown value: English, and on the public site still what the reader gets. The admin
 * says a failure in the reader's language through `useDescribeError` (`@craazzzyyfoxx/admin-kit/provider`).
 */
export function getApiErrorMessage(error: unknown, fallback = "Something went wrong"): string {
  if (error instanceof ApiError) {
    const msg = error.details.map(friendlyMessage).filter(Boolean).join("\n").trim();
    return msg || fallback;
  }
  if (error instanceof Error) {
    return error.message || fallback;
  }
  if (typeof error === "string") {
    return error || fallback;
  }
  return fallback;
}
