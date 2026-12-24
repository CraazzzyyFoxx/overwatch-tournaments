// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { tournamentQueryKeys } from "@/lib/tournament/query-keys";

import { useBroadcastMatch, type BroadcastMatch } from "./useBroadcastMatch";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TOURNAMENT = { id: 72, workspace_id: 5 };
const KEY = tournamentQueryKeys.encounters(TOURNAMENT.id, TOURNAMENT.workspace_id);

const encounter = (id: number, scoreOne: number, scoreTwo: number, overrides: object = {}) => ({
  id,
  best_of: 5,
  status: "open",
  result_status: "none",
  games: [],
  teams: [
    { id: 1, slot: 1, team_id: 7, name: "Nova", score: scoreOne },
    { id: 2, slot: 2, team_id: 8, name: "Void", score: scoreTwo }
  ],
  ...overrides
});

let client: QueryClient;
let root: Root;
let seen: BroadcastMatch | null;

function Probe({ onAir, next }: Readonly<{ onAir: number | null; next: number | null }>) {
  const match = useBroadcastMatch(TOURNAMENT, { encounterId: onAir, nextEncounterId: next });
  useEffect(() => {
    seen = match;
  });
  return null;
}
const mount = (onAir: number | null, next: number | null = null) =>
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe onAir={onAir} next={next} />
      </QueryClientProvider>
    )
  );
const settle = (change: () => unknown) =>
  act(async () => {
    change();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

describe("useBroadcastMatch", () => {
  it("knows nothing until a section loads the encounters, then follows them", async () => {
    mount(14);
    expect(seen).toBeNull();

    await settle(() => client.setQueryData(KEY, { results: [encounter(14, 1, 1)] }));
    expect(seen).toEqual({ encounterId: 14, onAir: true, first: "Nova", second: "Void", map: 3 });

    await settle(() => client.setQueryData(KEY, { results: [encounter(14, 2, 1)] }));
    expect(seen?.map).toBe(4);
  });

  it("counts a drawn map when the list carries the games", () => {
    const games = [{ state: "confirmed" }, { state: "confirmed" }, { state: "awaiting_result" }];
    client.setQueryData(KEY, { results: [encounter(14, 1, 0, { games })] });
    mount(14);

    expect(seen?.map).toBe(3);
  });

  it("names no map once the series is over", () => {
    client.setQueryData(KEY, {
      results: [encounter(14, 3, 1, { status: "completed", result_status: "confirmed" })]
    });
    mount(14);

    expect(seen).toMatchObject({ first: "Nova", map: null });
  });

  it("falls back to the next match, without a map", () => {
    client.setQueryData(KEY, { results: [encounter(15, 0, 0)] });
    mount(null, 15);

    expect(seen).toMatchObject({ encounterId: 15, onAir: false, map: null });
  });

  it("drops a list that went stale with no section re-reading it", async () => {
    client.setQueryData(KEY, { results: [encounter(14, 1, 0)] });
    mount(14);

    await settle(() => client.invalidateQueries({ queryKey: KEY }));
    expect(seen).toBeNull();
  });
});
