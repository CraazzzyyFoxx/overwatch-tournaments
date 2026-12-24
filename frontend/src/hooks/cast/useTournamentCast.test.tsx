// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import type { CastState, TournamentCast } from "@/types/cast.types";
import type { TournamentStreams } from "@/types/stream.types";

import { useTournamentCast, type OnAirMatches } from "./useTournamentCast";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const socket = vi.hoisted(() => ({
  topics: [] as string[],
  event: (_event: { event_type: string; data: unknown }) => {},
  subscribed: () => {}
}));
vi.mock("@/services/realtime.service", () => ({
  realtimeClient: {
    subscribe: (topic: string, onEvent: typeof socket.event, onSubscribed: () => void) => {
      socket.topics.push(topic);
      socket.event = onEvent;
      socket.subscribed = onSubscribed;
      return () => undefined;
    }
  }
}));

const TOURNAMENT = 72;
const KEY = tournamentQueryKeys.streams(TOURNAMENT);
const streams = (cast: TournamentCast | null): TournamentStreams => ({ official: [], participants: [], cast });
const state = (overrides: Partial<CastState>) =>
  ({ workspace_id: 5, revision: 1, tournament_id: TOURNAMENT, encounter_id: null, next_encounter_id: null, ...overrides }) as CastState;

let client: QueryClient;
let root: Root;
let seen: OnAirMatches;

function Probe({ running }: Readonly<{ running: boolean }>) {
  const { data } = useQuery<TournamentStreams>({ queryKey: KEY, queryFn: () => streams(null), enabled: false });
  const air = useTournamentCast({ tournamentId: running ? TOURNAMENT : undefined, workspaceId: 5, streams: data });
  useEffect(() => {
    seen = air;
  });
  return null;
}

/** Mounts the hook over a streams read that answered `cast`. */
function mount(cast: TournamentCast | null, running = true) {
  client.setQueryData(KEY, streams(cast));
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe running={running} />
      </QueryClientProvider>
    )
  );
}

const publish = (overrides: Partial<CastState>) =>
  act(() => socket.event({ event_type: "cast.updated", data: state(overrides) }));
/** A streams read lands. The cache tells its observers on the next tick. */
const read = (cast: TournamentCast | null) =>
  act(async () => {
    client.setQueryData(KEY, streams(cast));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  client = new QueryClient();
  socket.topics = [];
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

describe("useTournamentCast", () => {
  it("starts from the streams read and follows the community's topic", () => {
    mount({ encounter_id: 1, next_encounter_id: 2 });
    expect(seen).toEqual({ encounterId: 1, nextEncounterId: 2 });
    expect(socket.topics).toEqual(["workspace:5:cast"]);

    publish({ revision: 4, encounter_id: 2, next_encounter_id: 3 });
    expect(seen).toEqual({ encounterId: 2, nextEncounterId: 3 });
  });

  it("goes off the air when the community broadcasts another tournament", () => {
    mount({ encounter_id: 1, next_encounter_id: 2 });

    publish({ revision: 4, tournament_id: 99, encounter_id: 700 });
    expect(seen).toEqual({ encounterId: null, nextEncounterId: null });
  });

  it("ignores an event older than the one it already has", () => {
    mount(null);
    publish({ revision: 8, encounter_id: 3 });

    publish({ revision: 7, encounter_id: 2 });
    expect(seen.encounterId).toBe(3);
  });

  it("does not take what OBS reports for a change of match", () => {
    mount({ encounter_id: 1, next_encounter_id: null });

    act(() => socket.event({ event_type: "cast.obs", data: { scene: "pause", streaming: true } }));
    expect(seen.encounterId).toBe(1);
  });

  it("keeps the event over a read the edge answered with an older match", async () => {
    mount({ encounter_id: 1, next_encounter_id: null });
    publish({ revision: 4, encounter_id: 2 });

    await read({ encounter_id: 1, next_encounter_id: null });
    expect(seen.encounterId).toBe(2);
  });

  it("holds the last known match over a reconnect, then believes the fresh read", async () => {
    mount({ encounter_id: 1, next_encounter_id: null });
    publish({ revision: 4, encounter_id: 2 });

    await act(async () => {
      socket.subscribed();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen.encounterId).toBe(2);

    await read(null);
    expect(seen.encounterId).toBeNull();
  });

  it("marks nothing and opens no topic for a tournament that is not running", () => {
    mount({ encounter_id: 1, next_encounter_id: 2 }, false);

    expect(seen).toEqual({ encounterId: null, nextEncounterId: null });
    expect(socket.topics).toEqual([]);
  });
});
