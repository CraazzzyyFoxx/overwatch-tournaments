"use client";

import { useMemo, useState } from "react";

import { useViewTransitionState } from "@/app/balancer/mix/_room/useViewTransitionState";
import { seatedUuids } from "@/app/balancer/mix/pickup-lineup";
import type { CustomGame } from "@/services/custom-game.service";

/**
 * The mix as the page shows it. When somebody changes seats -- teams formed, another option paged to, two players
 * swapped -- the change plays as a view transition, so each name flies from the people list to its seat instead of the
 * page redrawing under the reader. Any other change (a tick, a rename, a map) lands at once.
 */
export function useSeatTransition(game: CustomGame): CustomGame {
  const seats = useMemo(
    () => game.lobbies.map((lobby) => `${lobby.lobby_index}:${seatedUuids(lobby).join()}`).join("|"),
    [game.lobbies]
  );
  const settled = useViewTransitionState(seats) === seats;
  // What stays on screen until the transition takes its picture of it.
  const [held, setHeld] = useState(game);
  if (settled && held !== game) setHeld(game);
  return settled ? game : held;
}
