import { idOf, parseCastPageQuery } from "@/lib/cast/layer-page";
import { isCastSceneKey } from "@/lib/cast/scenes";

import { SceneScreen } from "./SceneScreen";

/**
 * One scene of a community's broadcast, or one layer of it (`castLayerPath`), as
 * an OBS browser source or another site shows it. A wrong address draws nothing:
 * the site's 404 page would be on somebody's stream.
 */
export default async function CastScenePage({
  params,
  searchParams
}: Readonly<{
  params: Promise<{ community: string; scene: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}>) {
  const [{ community, scene }, query] = await Promise.all([params, searchParams]);
  const workspaceId = idOf(community);
  const view = parseCastPageQuery(query);
  if (workspaceId === null || view === null || !isCastSceneKey(scene)) return null;
  return <SceneScreen workspaceId={workspaceId} scene={scene} {...view} />;
}
