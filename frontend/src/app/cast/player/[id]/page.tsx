import { idOf } from "@/lib/cast/layer-page";

import { PlayerStripScreen } from "./PlayerStripScreen";

/** A player's own match for their stream. Like a scene, a wrong address draws nothing. */
export default async function PlayerStripPage({ params }: Readonly<{ params: Promise<{ id: string }> }>) {
  const playerId = idOf((await params).id);
  return playerId === null ? null : <PlayerStripScreen playerId={playerId} />;
}
