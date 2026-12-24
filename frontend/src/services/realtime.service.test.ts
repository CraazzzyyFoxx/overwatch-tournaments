import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { realtimeClient } from "@/services/realtime.service";
import { useRealtimeStore } from "@/stores/realtime.store";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import type { ServerRealtimeFrame } from "@/types/realtime.types";

const getAccessTokenCookie = vi.fn<() => Promise<string | undefined>>();
const refreshAccessToken = vi.fn();
vi.mock("@/lib/auth/tokens", () => ({
  getAccessTokenCookie: () => getAccessTokenCookie(),
  refreshAccessToken: () => refreshAccessToken(),
}));

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  receive(frame: ServerRealtimeFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  send(frame: string): void {
    this.sent.push(frame);
  }

  close(): void {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }
}

const originalWindow = globalThis.window;
const originalWebSocket = globalThis.WebSocket;
let cleanups: Array<() => void> = [];

function trackCleanup(cleanup: () => void): () => void {
  cleanups.push(cleanup);
  return cleanup;
}

function currentSocket(): MockWebSocket {
  const socket = MockWebSocket.instances.at(-1);
  if (!socket) throw new Error("Expected a realtime socket");
  return socket;
}

describe("realtime subscribed confirmations", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    cleanups = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { origin: "https://example.test", protocol: "https:", host: "example.test" } },
    });
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    useRealtimeStore.setState({
      connectionState: "idle",
      lastEventIdByTopic: {},
      topicErrors: {},
    });
    useAuthModalStore.setState({ isOpen: false, nextPath: "/" });
    // A signed-in viewer unless a case says otherwise: only they have a session to recover or lose.
    useAuthProfileStore.setState({ status: "authenticated" });
    getAccessTokenCookie.mockReset();
    refreshAccessToken.mockReset();
  });

  afterEach(() => {
    for (const cleanup of cleanups.reverse()) cleanup();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: originalWindow,
    });
    globalThis.WebSocket = originalWebSocket;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("notifies every current subscriber after storing the confirmed cursor", () => {
    const topic = "tournament:42:bracket";
    const observedCursors: number[] = [];
    const unsubscribeWithoutCallback = trackCleanup(realtimeClient.subscribe(topic, () => undefined));
    const unsubscribeFirst = trackCleanup(realtimeClient.subscribe(topic, () => undefined, () => {
      observedCursors.push(useRealtimeStore.getState().lastEventIdByTopic[topic]);
    }));
    const unsubscribeSecond = trackCleanup(realtimeClient.subscribe(topic, () => undefined, () => {
      observedCursors.push(useRealtimeStore.getState().lastEventIdByTopic[topic]);
    }));
    const socket = currentSocket();
    socket.open();

    socket.receive({ op: "subscribed", topic, cursor: 23 });

    expect(observedCursors).toEqual([23, 23]);

    unsubscribeFirst();
    socket.receive({ op: "subscribed", topic, cursor: 29 });
    expect(observedCursors).toEqual([23, 23, 29]);

    unsubscribeSecond();
    unsubscribeWithoutCallback();
  });

  it("notifies again after a reconnect confirmation", () => {
    // The client schedules its reconnect with a plain `setTimeout`, so the
    // backoff is driven rather than waited out.
    vi.useFakeTimers();
    const topic = "tournament:42:bracket";
    let confirmations = 0;
    const unsubscribe = trackCleanup(realtimeClient.subscribe(topic, () => undefined, () => {
      confirmations += 1;
    }));
    const firstSocket = currentSocket();
    firstSocket.open();
    firstSocket.receive({ op: "subscribed", topic, cursor: 1 });

    firstSocket.close();
    vi.advanceTimersByTime(1_050);
    const secondSocket = currentSocket();
    secondSocket.open();
    secondSocket.receive({ op: "subscribed", topic, cursor: 2 });

    expect(confirmations).toBe(2);
    unsubscribe();
    vi.useRealTimers();
  });

  it("spreads reconnect attempts while keeping exponential backoff", () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValueOnce(0.2).mockReturnValueOnce(0.8);
    const unsubscribe = trackCleanup(realtimeClient.subscribe("tournament:42:bracket", () => undefined));
    currentSocket().open();
    currentSocket().close();

    vi.advanceTimersByTime(599);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(MockWebSocket.instances).toHaveLength(2);

    // A failed handshake keeps increasing the backoff, with a fresh random delay.
    currentSocket().close();
    vi.advanceTimersByTime(1_799);
    expect(MockWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(MockWebSocket.instances).toHaveLength(3);

    currentSocket().close();
    unsubscribe();
    vi.advanceTimersByTime(30_000);
    expect(MockWebSocket.instances).toHaveLength(3);
  });

  it("does not treat an ordinary event as a subscription confirmation", () => {
    const topic = "tournament:42:bracket";
    let confirmations = 0;
    let events = 0;
    const unsubscribe = trackCleanup(realtimeClient.subscribe(topic, () => {
      events += 1;
    }, () => {
      confirmations += 1;
    }));
    const socket = currentSocket();
    socket.open();

    socket.receive({
      op: "event",
      topic,
      event: {
        event_id: 7,
        event_type: "tournament.updated",
        schema_version: 1,
        occurred_at: "2026-07-15T00:00:00Z",
        actor_user_id: null,
        data: { tournament_id: 42, reason: "results_changed" },
      },
    });

    expect(events).toBe(1);
    expect(confirmations).toBe(0);
    unsubscribe();
  });

  it("reports a failed confirmation callback and continues notifying subscribers", () => {
    const topic = "tournament:42:bracket";
    const reported: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => reported.push(args);
    let confirmations = 0;

    try {
      trackCleanup(realtimeClient.subscribe(topic, () => undefined, () => {
        throw new Error("confirmation failed");
      }));
      trackCleanup(realtimeClient.subscribe(topic, () => undefined, () => {
        confirmations += 1;
      }));
      const socket = currentSocket();
      socket.open();

      socket.receive({ op: "subscribed", topic, cursor: 31 });
      socket.receive({ op: "subscribed", topic, cursor: 32 });

      expect(confirmations).toBe(2);
      expect(reported).toHaveLength(2);
      expect(useRealtimeStore.getState().lastEventIdByTopic[topic]).toBe(32);
    } finally {
      console.error = originalError;
    }
  });

  it("reports a failed event handler and continues dispatching events", () => {
    const topic = "tournament:42:bracket";
    const reported: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => reported.push(args);
    let events = 0;

    try {
      trackCleanup(realtimeClient.subscribe(topic, () => {
        throw new Error("event failed");
      }));
      trackCleanup(realtimeClient.subscribe(topic, () => {
        events += 1;
      }));
      const socket = currentSocket();
      socket.open();

      for (const eventId of [41, 42]) {
        socket.receive({
          op: "event",
          topic,
          event: {
            event_id: eventId,
            event_type: "tournament.updated",
            schema_version: 1,
            occurred_at: "2026-07-15T00:00:00Z",
            actor_user_id: null,
            data: { tournament_id: 42, reason: "results_changed" },
          },
        });
      }

      expect(events).toBe(2);
      expect(reported).toHaveLength(2);
      expect(useRealtimeStore.getState().lastEventIdByTopic[topic]).toBe(42);
    } finally {
      console.error = originalError;
    }
  });

  it("reset() drops the live socket and reconnects, re-subscribing open topics", () => {
    const topic = "tournament:42:bracket";
    trackCleanup(realtimeClient.subscribe(topic, () => undefined));
    const first = currentSocket();
    first.open();
    expect(first.readyState).toBe(MockWebSocket.OPEN);

    realtimeClient.reset();
    expect(first.readyState).toBe(MockWebSocket.CLOSED);

    const second = currentSocket();
    expect(second).not.toBe(first);
    second.open();
    expect(
      second.sent.some((f) => f.includes('"op":"subscribe"') && f.includes(topic)),
    ).toBe(true);
  });

  it("reset() with no live subscriptions is a safe no-op and stays idle", () => {
    const topic = "tournament:7:bracket";
    const unsubscribe = realtimeClient.subscribe(topic, () => undefined);
    currentSocket().open();
    unsubscribe();

    realtimeClient.reset();
    expect(useRealtimeStore.getState().connectionState).toBe("idle");
  });

  it("re-handshakes after a refresh instead of prompting login when the session is alive", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    getAccessTokenCookie.mockResolvedValue(undefined); // cookie expired before the reconnect
    refreshAccessToken.mockResolvedValue({ status: "refreshed", token: "fresh" });
    const topic = "tournament:1:balancer";
    trackCleanup(realtimeClient.subscribe(topic, () => undefined));
    const stale = currentSocket();
    stale.open();

    stale.receive({ op: "error", topic, code: "auth_required", message: "Log in" });
    await vi.waitFor(() => expect(currentSocket()).not.toBe(stale));
    expect(useAuthModalStore.getState().isOpen).toBe(false);

    // Still anonymous after re-handshaking: a real denial, prompt (no reconnect loop).
    const recovered = currentSocket();
    recovered.open();
    recovered.receive({ op: "error", topic, code: "auth_required", message: "Log in" });
    expect(useAuthModalStore.getState().isOpen).toBe(true);
    expect(currentSocket()).toBe(recovered);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith("Realtime subscription error", {
      op: "error",
      topic,
      code: "auth_required",
      message: "Log in"
    });
  });

  it("opens the login modal when auth_required arrives and the session is dead", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    getAccessTokenCookie.mockResolvedValue(undefined);
    refreshAccessToken.mockResolvedValue({ status: "unauthenticated" });
    const topic = "tournament:1:balancer";
    trackCleanup(realtimeClient.subscribe(topic, () => undefined));
    currentSocket().open();

    currentSocket().receive({ op: "error", topic, code: "auth_required", message: "Log in" });
    await vi.waitFor(() => expect(useAuthModalStore.getState().isOpen).toBe(true));
    expect(warn).toHaveBeenCalledWith("Realtime subscription error", {
      op: "error",
      topic,
      code: "auth_required",
      message: "Log in"
    });
  });

  it("does not open the login modal on a plain forbidden error", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const topic = "tournament:1:balancer";
    trackCleanup(realtimeClient.subscribe(topic, () => undefined));
    currentSocket().open();

    currentSocket().receive({ op: "error", topic, code: "forbidden", message: "no" });
    expect(useAuthModalStore.getState().isOpen).toBe(false);
    expect(warn).toHaveBeenCalledWith("Realtime subscription error", {
      op: "error",
      topic,
      code: "forbidden",
      message: "no"
    });
  });

  it("neither refreshes nor prompts a visitor who never signed in", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    useAuthProfileStore.setState({ status: "anonymous" });
    const topic = "workspace:3:invalidation";
    trackCleanup(realtimeClient.subscribe(topic, () => undefined));
    const socket = currentSocket();
    socket.open();

    socket.receive({ op: "error", topic, code: "auth_required", message: "Log in" });

    expect(useAuthModalStore.getState().isOpen).toBe(false);
    expect(getAccessTokenCookie).not.toHaveBeenCalled();
    expect(refreshAccessToken).not.toHaveBeenCalled();
    expect(currentSocket()).toBe(socket);
    // Not swallowed: the consumer still sees its topic refused.
    expect(useRealtimeStore.getState().topicErrors[topic]).toEqual({ code: "auth_required", message: "Log in" });
  });

  it("does not prompt a visitor still being identified whose session turns out dead", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    useAuthProfileStore.setState({ status: "loading" });
    getAccessTokenCookie.mockResolvedValue(undefined);
    const refresh = Promise.withResolvers<{ status: "unauthenticated" }>();
    refreshAccessToken.mockReturnValue(refresh.promise);
    const topic = "workspace:3:invalidation";
    trackCleanup(realtimeClient.subscribe(topic, () => undefined));
    currentSocket().open();

    currentSocket().receive({ op: "error", topic, code: "auth_required", message: "Log in" });

    await vi.waitFor(() => expect(refreshAccessToken).toHaveBeenCalled());
    refresh.resolve({ status: "unauthenticated" });
    // The recovery awaited this same promise first, so its continuation has run by the time this one does.
    await refresh.promise;
    expect(useAuthModalStore.getState().isOpen).toBe(false);
  });
});

describe("a page that must stay connected while hidden", () => {
  it("keeps the heartbeat and the reconnect going when its own timers are frozen", async () => {
    // A hidden page: timers of the page never fire, a worker's do.
    vi.useFakeTimers();
    const workers: { interval: number; onmessage: (() => void) | null; stopped: boolean }[] = [];
    const tick = (ms: number) =>
      workers.filter((worker) => worker.interval === ms && !worker.stopped).forEach((worker) => worker.onmessage?.());
    let interval = 0;
    vi.stubGlobal("Blob", class { constructor([source]: string[]) { interval = Number(/, ([\d.]+)\)$/.exec(source)![1]); } });
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
    vi.stubGlobal("Worker", class {
      onmessage: (() => void) | null = null;
      interval = interval;
      stopped = false;
      constructor() { workers.push(this); }
      terminate() { this.stopped = true; }
    });
    vi.stubGlobal("window", { location: { origin: "https://example.test", protocol: "https:", host: "example.test" } });
    vi.stubGlobal("WebSocket", MockWebSocket);
    MockWebSocket.instances = [];
    vi.resetModules();
    const { realtimeClient: client } = await import("@/services/realtime.service");

    const unsubscribe = client.subscribe("workspace:9:cast", () => undefined);
    currentSocket().open();
    // Turned on over a heartbeat that is already running.
    client.keepAliveWhenHidden();
    const pings = () => currentSocket().sent.filter((frame) => frame.includes('"ping"')).length;
    tick(25_000);
    currentSocket().receive({ op: "pong" });
    tick(25_000);
    expect(pings()).toBe(2);

    // No pong: the dead socket is closed and replaced, again without a timer of the page.
    tick(10_000);
    expect(currentSocket().readyState).toBe(MockWebSocket.CLOSED);
    const reconnect = workers.at(-1)!;
    expect(reconnect.interval).toBeLessThanOrEqual(1_000);
    reconnect.onmessage!();
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(reconnect.stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    unsubscribe();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
