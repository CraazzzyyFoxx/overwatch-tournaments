import { apiFetch } from "@/lib/api/fetch";

/**
 * A public read as an anonymous visitor, whoever opened the address. For what
 * goes to shared caches and other people's screens (share cards, calendar
 * feeds): an organizer's session would put a hidden tournament in it. Uncached
 * here; the gateway caches these reads and drops them on change.
 */
export async function readPublic<T>(path: string, query?: Record<string, unknown>): Promise<T> {
  const response = await apiFetch(path, {
    query,
    skipAuth: true,
    skipRefreshRetry: true,
    skipWorkspace: true,
    cache: "no-store"
  });
  return response.json();
}
