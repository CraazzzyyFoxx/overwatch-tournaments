import { idOf } from "@/lib/cast/layer-page";

import { LiveScreen } from "./LiveScreen";

/**
 * Every scene of a community's broadcast in one OBS browser source. A wrong
 * address draws nothing: the site's 404 page would be on somebody's stream.
 */
export default async function CastLivePage({ params }: Readonly<{ params: Promise<{ community: string }> }>) {
  const workspaceId = idOf((await params).community);
  return workspaceId === null ? null : <LiveScreen workspaceId={workspaceId} />;
}
