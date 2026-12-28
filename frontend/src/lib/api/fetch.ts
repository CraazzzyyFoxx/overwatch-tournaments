import { cache } from "react";
import { getAccessTokenCookie } from "@/lib/auth/tokens";
import { retryWithRefreshOnUnauthorized } from "@/lib/auth/request";
import { ApiError, isNotFoundError, NetworkError, parseApiError } from "./error";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { internalApiOrigin } from "./routes";

// Default timeout (ms) for server-side (SSR) fetches. A hung or looping upstream
// must not block a render indefinitely or pile up requests that exhaust the Node
// process; client fetches stay untimed unless a caller passes options.timeout.
const DEFAULT_SERVER_TIMEOUT_MS = 15_000;

// ─── Types ──────────────────────────────────────────────────────────────────

interface ApiFetchOptions {
  query?: Record<string, unknown>;
  body?: unknown;
  method?: string;
  token?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  cache?: RequestCache;
  /**
   * Next.js Data Cache options. Set `revalidate` (seconds) to cache a public,
   * server-side GET in the Data Cache (works even after cookies() are read);
   * `tags` enable on-demand `revalidateTag`. Ignored by the browser on client
   * fetches. Only use for responses that depend solely on the URL (public data).
   */
  next?: { revalidate?: number | false; tags?: string[] };
  timeout?: number;
  skipWorkspace?: boolean;
  /**
   * Skip reading the access-token cookie (and thus `cookies()`). Required for
   * callers running inside `unstable_cache`, where Next.js forbids dynamic APIs
   * — e.g. the sitemap's public user fetch. Combine with `skipWorkspace`.
   */
  skipAuth?: boolean;
  /**
   * Suppress the built-in refresh-and-retry on 401. For callers that own the
   * refresh decision themselves because they need the *outcome*, not just the
   * retried response — the auth-profile store distinguishes a dead session
   * (go anonymous) from a transient refresh failure (keep the known identity).
   */
  skipRefreshRetry?: boolean;
  throwOnError?: boolean;
}

// ─── Per-domain behaviour (keyed by the domain segment) ──────────────────────
//
// Every gateway path is `/api/v{n}/<domain>/...` — one version axis, always the
// second segment (docs/frontend-zones.md's sibling rule for the API; the
// generated reference is at /api/docs). Behaviour — workspace injection and the
// default cache — is attached per domain, so it keys off segment THREE, not a
// top-level prefix. Callers pass the full gateway path:
//   apiFetch("/api/v1/tournaments/5")
//   apiFetch("/api/v1/balancer/config")
//   apiFetch("/api/v1/auth/me")

const cachePolicy = process.env.NEXT_PUBLIC_CACHE_POLICY;

function resolveMainCache(): RequestCache {
  switch (cachePolicy) {
    case "no-cache":
      return "no-cache";
    case "network-only":
      return "no-store";
    default:
      return "default";
  }
}

interface DomainBehavior {
  injectWorkspace: boolean;
  defaultCache: RequestCache;
}

/**
 * Domains that are NOT workspace-scoped: the server resolves the audience from
 * the credential instead. Identity is per-credential; the inbox and the
 * announcement feed are per-user unions of every workspace the caller belongs
 * to, so injecting one workspace id would narrow them wrongly. The recap
 * has its own explicit year and scope selection. All of these domains are
 * also never cached — a stale answer here is a wrong answer (a signed-out
 * viewer seeing the previous account's profile).
 */
const UNSCOPED_DOMAINS: Record<string, true> = {
  recap: true,
  auth: true,
  notifications: true,
  announcements: true
};

/**
 * Workspace-scoped, but edited while they are being watched: a balance run, an
 * analytics job, a live stream list. They opt out of the cache policy so a
 * `default` HTTP cache can never serve a superseded board.
 */
const LIVE_DOMAINS: Record<string, true> = { balancer: true, analytics: true, streams: true };

/** `/api/v1/auth/me` -> "auth". Empty for a non-gateway path. */
function domainOf(path: string): string {
  const match = /^\/api\/v\d+\/([^/?#]+)/.exec(path);
  return match ? match[1] : "";
}

function domainBehavior(path: string): DomainBehavior {
  const domain = domainOf(path);
  if (UNSCOPED_DOMAINS[domain]) {
    return { injectWorkspace: false, defaultCache: "no-store" };
  }
  if (LIVE_DOMAINS[domain]) {
    return { injectWorkspace: true, defaultCache: "no-store" };
  }
  // The main resource surface (tournaments, users, admin, …) and anything a
  // caller invents: workspace-scoped, cached per policy. Defaulting an unknown
  // path to scoped is the safe direction — an unscoped read of scoped data
  // leaks across tenants, a redundant workspace_id is ignored.
  return { injectWorkspace: true, defaultCache: resolveMainCache() };
}

// ─── Workspace ID (server-side, cached per request) ─────────────────────────

// Platform-host default: cookie-less server renders (crawlers, first visits,
// opengraph-image routes) carry no workspace header/cookie, but /api/v1 reads
// are fail-closed and 400 without workspace_id. Mirror the client's rule
// (resolveCurrentWorkspaceId: first workspace) so public SSR renders scoped
// data instead of erroring. Raw fetch, not apiFetch: no recursion into the
// workspace injection below and no auth-cookie read. Cached in the Data Cache
// so the gateway sees at most one hit per revalidate window.
const getDefaultWorkspaceId = cache(async (): Promise<string | undefined> => {
  try {
    const base = internalApiOrigin() ?? (await getServerRequestOrigin());
    if (!base) return undefined;
    const res = await fetch(`${base}/api/v1/workspaces`, { next: { revalidate: 300 } });
    if (!res.ok) return undefined;
    const workspaces: { id: number }[] = await res.json();
    return workspaces[0] ? String(workspaces[0].id) : undefined;
  } catch {
    return undefined;
  }
});

const getServerWorkspaceId = cache(async (): Promise<string | undefined> => {
  try {
    const { headers, cookies } = await import("next/headers");
    const headerId = (await headers()).get("x-owt-workspace-id");
    if (headerId) return headerId;
    const cookieStore = await cookies();
    const cookieId =
      cookieStore.get("owt-workspace-id")?.value ?? cookieStore.get("aqt-workspace-id")?.value;
    if (cookieId) return cookieId;
  } catch {
    // No ambient request state (e.g. unstable_cache): keep prior behavior —
    // callers there pass an explicit workspace or skipWorkspace.
    return undefined;
  }
  // Tenant hosts always carry the proxy-set header, so reaching here
  // means the platform host (or a proxy-excluded path): use the default.
  return getDefaultWorkspaceId();
});

const getServerRequestOrigin = cache(async (): Promise<string | undefined> => {
  const configuredOrigin = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "");

  try {
    const { headers } = await import("next/headers");
    const headersList = await headers();
    const forwardedHost = headersList.get("x-forwarded-host") ?? headersList.get("host");
    const host = forwardedHost?.split(",")[0]?.trim();

    if (!host) {
      return configuredOrigin;
    }

    const forwardedProto = headersList.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const protocol =
      forwardedProto ||
      (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");

    return `${protocol}://${host}`;
  } catch {
    return configuredOrigin;
  }
});

// ─── Query Param Serialization ──────────────────────────────────────────────

function appendParams(params: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null) return;

  if (Array.isArray(value)) {
    for (const item of value) {
      params.append(key, String(item));
    }
  } else if (typeof value === "object") {
    for (const subKey in value as Record<string, unknown>) {
      appendParams(params, key, (value as Record<string, unknown>)[subKey]);
    }
  } else {
    params.append(key, String(value));
  }
}

// resolveBaseUrl returns the origin to prepend to the (relative) gateway path.
// Client: "" (same-origin). Server: the internal gateway base, or the incoming
// request origin as a fallback when NEXT_INTERNAL_API_URL is unset.
async function resolveBaseUrl(): Promise<string> {
  if (typeof window !== "undefined") {
    return "";
  }

  const internal = internalApiOrigin();
  if (internal) {
    return internal;
  }

  const origin = await getServerRequestOrigin();
  if (!origin) {
    throw new Error(
      "Cannot resolve the API base URL on the server (set NEXT_INTERNAL_API_URL)",
    );
  }
  return origin;
}

// ─── Failure log ────────────────────────────────────────────────────────────

/** Paths whose next segment is a capability token: whoever holds it can open the room or the card. */
const TOKEN_SEGMENT = /\/(scrims|recap\/cards)\/[^/?]+/;

/**
 * One line per failed server-side read. Many server components hide a block
 * whose read failed (`.catch(() => null)`), so without it nobody learns that
 * the block is broken. Signed out, forbidden and not found are answers.
 */
function logServerFailure(method: string, pathWithQuery: string, error: unknown, timedOutAfterMs?: number): void {
  let reason: string;
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403 || isNotFoundError(error)) return;
    reason = `${error.status} ${error.message}`;
  } else if (timedOutAfterMs !== undefined) {
    reason = `no answer in ${timedOutAfterMs} ms`;
  } else {
    // Node's own message is "fetch failed"; what went wrong is in the cause.
    const { message, cause } = error as Error & { cause?: { code?: string; message?: string } };
    reason = [message, cause?.code ?? cause?.message].filter(Boolean).join(": ");
  }
  const target = pathWithQuery.replace(TOKEN_SEGMENT, "/$1/***");
  console.error(`[apiFetch] ${method} ${target} failed: ${reason.replace(/\s+/g, " ")}`);
}

// ─── Main Function ──────────────────────────────────────────────────────────

export async function apiFetch(
  path: string,
  options: ApiFetchOptions = {},
): Promise<Response> {
  const behavior = domainBehavior(path);
  const throwOnError = options.throwOnError ?? true;

  // Extract inline query params from path (e.g. "/api/v1/users?page=1")
  let cleanPath = path;
  const params = new URLSearchParams();
  const qIndex = path.indexOf("?");
  if (qIndex !== -1) {
    cleanPath = path.slice(0, qIndex);
    const inline = new URLSearchParams(path.slice(qIndex + 1));
    inline.forEach((v, k) => params.append(k, v));
  }
  if (!cleanPath.startsWith("/")) {
    cleanPath = `/${cleanPath}`;
  }

  // Auto-inject workspace_id
  if (
    behavior.injectWorkspace &&
    !options.skipWorkspace &&
    !options.query?.workspace_id &&
    !params.has("workspace_id")
  ) {
    const clientScope = typeof window !== "undefined" ? useWorkspaceStore.getState() : null;
    const workspaceId = clientScope
      ? clientScope.hostLockedWorkspaceId ?? clientScope.entityWorkspaceId ?? clientScope.currentWorkspaceId
      : await getServerWorkspaceId();

    if (workspaceId != null) {
      params.append("workspace_id", String(workspaceId));
    }
  }

  // Serialize query options
  if (options.query) {
    for (const key in options.query) {
      appendParams(params, key, options.query[key]);
    }
  }

  // Build URL
  const baseUrl = await resolveBaseUrl();
  const qs = params.toString();
  const pathWithQuery = qs ? `${cleanPath}?${qs}` : cleanPath;
  const url = `${baseUrl}${pathWithQuery}`;

  // Auth token. `skipAuth` avoids reading the cookie (a dynamic API) — required
  // for callers inside `unstable_cache` (e.g. the sitemap's public fetch).
  const initialToken = options.skipAuth ? undefined : (options.token ?? (await getAccessTokenCookie()));

  // Headers
  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData;
  const headers: Record<string, string> = { ...options.headers };
  if (!isFormData && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  // Timeout. Honor an explicit options.timeout; otherwise apply a default on the
  // server so a hung/slow/looping upstream can't block SSR indefinitely (and pile
  // up requests that exhaust the Node process). Client fetches keep prior behavior.
  let abortController: AbortController | undefined;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let signal = options.signal;

  const effectiveTimeout =
    options.timeout ?? (typeof window === "undefined" ? DEFAULT_SERVER_TIMEOUT_MS : undefined);
  if (effectiveTimeout) {
    // Beside the caller's own signal: React Query hands one to every prefetch, and it never fires on the server.
    abortController = new AbortController();
    signal = signal ? AbortSignal.any([signal, abortController.signal]) : abortController.signal;
    timeoutId = setTimeout(() => abortController!.abort(), effectiveTimeout);
  }

  // Request runner (for auth retry)
  const runRequest = async (tokenToUse?: string): Promise<Response> => {
    const requestHeaders: Record<string, string> = { ...headers };
    if (tokenToUse) {
      requestHeaders.Authorization = `Bearer ${tokenToUse}`;
    }

    const init: RequestInit & { next?: { revalidate?: number | false; tags?: string[] } } = {
      headers: requestHeaders,
      body: isFormData ? (options.body as FormData) : options.body ? JSON.stringify(options.body) : undefined,
      method: options.method || "GET",
      signal,
    };
    if (options.next) {
      // An explicit revalidate enables the Data Cache even when the route is
      // dynamic (cookies read) and the request carries an Authorization header.
      init.next = options.next;
      if (options.cache) init.cache = options.cache;
    } else {
      init.cache = options.cache ?? behavior.defaultCache;
    }
    return fetch(url, init).catch((cause: unknown) => {
      const timedOut = abortController?.signal.aborted;
      // `fetch` rejects with a TypeError when no answer came; the caller's own abort keeps its error.
      throw timedOut || cause instanceof TypeError
        ? new NetworkError(init.method ?? "GET", cause as Error, timedOut)
        : cause;
    });
  };

  try {
    const initial = await runRequest(initialToken);
    const response = options.skipRefreshRetry
      ? initial
      : await retryWithRefreshOnUnauthorized({
          response: initial,
          token: options.token,
          runRequest,
        });

    if (!response.ok && throwOnError) {
      throw await parseApiError(response, options.method ?? "GET");
    }

    return response;
  } catch (error) {
    if (typeof window === "undefined" && throwOnError && !options.signal?.aborted) {
      logServerFailure(
        options.method || "GET",
        pathWithQuery,
        error,
        abortController?.signal.aborted ? effectiveTimeout : undefined
      );
    }
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}
