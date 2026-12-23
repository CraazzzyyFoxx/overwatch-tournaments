import { cache } from "react";
import { cookies } from "next/headers";

import { ALL_DISCIPLINES, DISCIPLINE_COOKIE } from "@/lib/site/discipline-scope";
import { STATS_SCOPE_COOKIE } from "@/lib/site/stats-scope";

/** The community and game the sidebar's scope control is set to, read where the feed renders. */
export const homeScope = cache(async () => {
  const store = await cookies();
  const id = Number(store.get("owt-workspace-id")?.value);
  const game = store.get(DISCIPLINE_COOKIE)?.value;
  return {
    workspaceId:
      store.get(STATS_SCOPE_COOKIE)?.value === "workspace" && Number.isFinite(id)
        ? id
        : ("all" as const),
    discipline: game && game !== ALL_DISCIPLINES ? game : null
  };
});
