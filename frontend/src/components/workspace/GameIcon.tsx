"use client";

import { GameMark } from "@/components/workspace/GameMark";
import { useGameDescriptors } from "@/hooks/useGameDescriptors";
import type { DisciplineDescriptor } from "@/types/discipline.types";

/**
 * A game's icon by its slug (discipline code): non-interactive, with the game's name for assistive tech and on hover
 * (row marks, spec §6.1). Nothing for a slug the installed games do not know. A caller that already holds the
 * descriptor passes it, and the icon does not wait for the installed games.
 */
export function GameIcon({
  slug,
  game: given,
  size = 14
}: Readonly<{ slug: string; game?: DisciplineDescriptor; size?: number }>) {
  const installed = useGameDescriptors().get(slug);
  const game = given ?? installed;
  if (!game) return null;
  return (
    <span title={game.name} className="inline-flex shrink-0 items-center">
      <GameMark discipline={game} size={size} decorative />
      <span className="sr-only">{game.name}</span>
    </span>
  );
}
