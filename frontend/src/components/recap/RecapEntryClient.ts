import { apiFetch } from "@/lib/api/fetch";
import type { RecapCatalog } from "@/types/recap.types";

// The recap endpoints are platform-wide and per-viewer: no workspace filter,
// and never a cached answer (the response carries `admin` and `personal`).
const OPTIONS = { skipWorkspace: true, cache: "no-store" } as const;

export async function fetchRecapCatalog(signal?: AbortSignal): Promise<RecapCatalog> {
  const response = await apiFetch("/api/v1/recap", { ...OPTIONS, signal });
  return response.json();
}
