// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useInvalidation, type UseInvalidationOptions } from "@/hooks/useInvalidation";
import { useRealtimeStore } from "@/stores/realtime.store";
import type { RealtimeEventEnvelope } from "@/types/realtime.types";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/**
 * What the single invalidation consumer does with an event, not how it gets
 * one: `useRealtimeTopic` is mocked so a test can fire what the realtime client
 * would (same shape as useRealtimeCoalescedRefetch.test.ts), while the real
 * coalescer and the real resource table run underneath.
 */
type TopicSubscription = {
  onEvent: (event: RealtimeEventEnvelope) => void;
  onSubscribed?: () => void;
};
const subscriptions = new Map<string, TopicSubscription>();

vi.mock("@/hooks/useRealtimeTopic", () => ({
  useRealtimeTopic: (
    topic: string | null | undefined,
    onEvent: (event: RealtimeEventEnvelope) => void,
    _deps: unknown[],
    onSubscribed?: () => void,
  ) => {
    if (!topic) return;
    subscriptions.set(topic, { onEvent, onSubscribed });
  },
}));

/** Past MIN_DELAY_MS + the whole JITTER_MS window, so a flush is due. */
const FLUSH_MS = 3_000;

let eventIdCounter = 0;
function fireEvent(topic: string, resources: unknown): void {
  const subscription = subscriptions.get(topic);
  if (!subscription) throw new Error(`no subscription registered for topic "${topic}"`);
  act(() => {
    subscription.onEvent({
      event_id: ++eventIdCounter,
      event_type: "invalidation",
      schema_version: 1,
      occurred_at: "2026-09-09T00:00:00Z",
      actor_user_id: null,
      data: { resources },
    });
  });
}

let container: HTMLDivElement;
let root: Root | undefined;
let queryClient: QueryClient;
/** Every key handed to `invalidateQueries`, serialized, in call order. */
let invalidatedKeys: string[];

function Harness(props: UseInvalidationOptions) {
  useInvalidation(props);
  return null;
}

function render(props: UseInvalidationOptions): void {
  act(() => {
    root?.render(
      createElement(QueryClientProvider, { client: queryClient }, createElement(Harness, props)),
    );
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  subscriptions.clear();
  eventIdCounter = 0;
  invalidatedKeys = [];
  useRealtimeStore.setState({ connectionState: "idle" });
  queryClient = new QueryClient();
  vi.spyOn(queryClient, "invalidateQueries").mockImplementation((filters) => {
    invalidatedKeys.push(JSON.stringify(filters?.queryKey));
    return Promise.resolve();
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useInvalidation", () => {
  it("drops the union of two resources' keys, each exactly once", () => {
    render({ scopeKind: "tournament", scopeId: 42, workspaceId: 7 });

    // Two events naming overlapping resource sets: the flush is one, and a key
    // both resources stale is dropped once, not twice.
    fireEvent("tournament:42:invalidation", ["tournament.teams"]);
    fireEvent("tournament:42:invalidation", ["tournament.teams", "tournament.standings"]);
    act(() => vi.advanceTimersByTime(FLUSH_MS));

    // tournament.teams
    expect(invalidatedKeys).toContain(JSON.stringify(["teams", 42]));
    expect(invalidatedKeys).toContain(JSON.stringify(["balancer-public", "balance", 42]));
    // tournament.standings
    expect(invalidatedKeys).toContain(JSON.stringify(["standings", 42]));
    expect(invalidatedKeys).toContain(JSON.stringify(["character-playtime", "tournament", 42]));
    expect(new Set(invalidatedKeys).size).toBe(invalidatedKeys.length);
  });

  it("ignores an unknown resource without dropping the known ones with it", () => {
    render({ scopeKind: "tournament", scopeId: 42 });

    fireEvent("tournament:42:invalidation", ["tournament.from_the_future", "tournament.stages"]);
    act(() => vi.advanceTimersByTime(FLUSH_MS));

    expect(invalidatedKeys).toEqual([JSON.stringify(["admin", "stages", 42])]);
  });

  it("stays silent for an event naming no resource this client knows", () => {
    render({ scopeKind: "tournament", scopeId: 42 });

    fireEvent("tournament:42:invalidation", ["tournament.from_the_future"]);
    fireEvent("tournament:42:invalidation", []);
    fireEvent("tournament:42:invalidation", undefined);
    act(() => vi.advanceTimersByTime(FLUSH_MS));

    expect(invalidatedKeys).toEqual([]);
  });

  it("does not carry a pending resource across a scope change", () => {
    render({ scopeKind: "tournament", scopeId: 42 });
    // Accumulated but never flushed: it belongs to tournament 42.
    fireEvent("tournament:42:invalidation", ["tournament.teams"]);

    render({ scopeKind: "tournament", scopeId: 99 });
    fireEvent("tournament:99:invalidation", ["tournament.stages"]);
    act(() => vi.advanceTimersByTime(FLUSH_MS));

    expect(invalidatedKeys).toEqual([JSON.stringify(["admin", "stages", 99])]);
  });

  it("catches up on subscribe only for keys not read moments ago", () => {
    // The real invalidation: the predicate decides, not the key list.
    vi.mocked(queryClient.invalidateQueries).mockRestore();
    queryClient.setQueryData(["teams", 42], [], { updatedAt: Date.now() });
    queryClient.setQueryData(["standings", 42], [], { updatedAt: Date.now() - 60_000 });
    render({ scopeKind: "tournament", scopeId: 42 });

    act(() => subscriptions.get("tournament:42:invalidation")?.onSubscribed?.());
    act(() => vi.advanceTimersByTime(FLUSH_MS));

    expect(queryClient.getQueryState(["teams", 42])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(["standings", 42])?.isInvalidated).toBe(true);
  });

  /**
   * The first read left the server before predictions opened: `invalidateQueries` alone would join it and show the odds
   * it brings.
   */
  it.each(["event", "subscribe"])("starts a first read of the odds over on %s", async (moment) => {
    vi.mocked(queryClient.invalidateQueries).mockRestore();
    const answers = new Map<string, ((value: string) => void)[]>();
    const watch = (name: string) => {
      const waiting: ((value: string) => void)[] = [];
      answers.set(name, waiting);
      return new QueryObserver(queryClient, {
        queryKey: ["tournament", 42, name],
        queryFn: () => new Promise<string>((resolve) => waiting.push(resolve))
      }).subscribe(() => undefined);
    };
    const stop = [watch("odds"), watch("predictions")];
    render({ scopeKind: "tournament", scopeId: 42 });

    if (moment === "event") fireEvent("tournament:42:invalidation", ["tournament.flow"]);
    else act(() => subscriptions.get("tournament:42:invalidation")?.onSubscribed?.());
    await act(() => vi.advanceTimersByTimeAsync(FLUSH_MS));
    for (const waiting of answers.values()) {
      waiting.forEach((resolve, read) => resolve(read === 0 ? "before" : "after"));
    }
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(queryClient.getQueryData(["tournament", 42, "odds"])).toBe("after");
    // Everything else keeps its one request.
    expect(answers.get("predictions")).toHaveLength(1);
    stop.forEach((unsubscribe) => unsubscribe());
  });
});
