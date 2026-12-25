import { apiFetch } from "@/lib/api/fetch";
import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import type { SiteSearch } from "@/types/search.types";

const searchService = {
  /** Everything `query` finds, the closest match first: on the whole site, or in one community. */
  async search(query: string, scope: WorkspaceAxis, signal?: AbortSignal): Promise<SiteSearch> {
    return apiFetch("/api/v1/search", { query: { query, workspace_id: scope }, signal }).then(
      (res) => res.json()
    );
  }
};

export default searchService;
