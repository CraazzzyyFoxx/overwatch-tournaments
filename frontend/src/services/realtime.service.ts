"use client";

import { useRealtimeStore } from "@/stores/realtime.store";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import { getAccessTokenCookie, refreshAccessToken } from "@/lib/auth/tokens";
import { isExpiredOrNearExpiry } from "@/lib/auth/jwt";
import { backgroundInterval, pageInterval, type Interval } from "@/lib/realtime/background-interval";
import type {
  ClientRealtimeFrame,
  EventFrame,
  RealtimeEventEnvelope,
  ServerRealtimeFrame
} from "@/types/realtime.types";

type RealtimeHandler<TData = Record<string, unknown>> = (
  event: RealtimeEventEnvelope<TData>
) => void;

type RealtimeSubscription = {
  onEvent: RealtimeHandler;
  onSubscribed?: () => void;
};

type TopicHandlers = Map<number, RealtimeSubscription>;

const HEARTBEAT_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** The sign-in prompt is for a session that died under a signed-in viewer, never for a visitor still being identified. */
function promptSignIn(): void {
  if (useAuthProfileStore.getState().status === "authenticated") {
    useAuthModalStore.getState().open();
  }
}

function buildRealtimeWebSocketUrl(
  realtimeBase: string | undefined = undefined,
  origin = typeof window !== "undefined" ? window.location.origin : "http://localhost"
): string {
  if (realtimeBase) {
    const url = new URL(realtimeBase, origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const pathname = url.pathname.replace(/\/$/, "");
    url.pathname = pathname.endsWith("/ws") ? pathname : `${pathname}/ws`;
    url.search = "";
    return url.toString();
  }

  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/v1/realtime/ws`;
}

class RealtimeClient {
  private socket: WebSocket | null = null;
  private every: Interval = pageInterval;
  // Each holds what stops the timer.
  private reconnectTimer: (() => void) | null = null;
  private heartbeatTimer: (() => void) | null = null;
  private pongTimer: (() => void) | null = null;
  private reconnectAttempt = 0;
  private nextHandlerId = 1;
  private handlersByTopic = new Map<string, TopicHandlers>();
  private authRecovery: Promise<void> | null = null;
  private recoveredSocket: WebSocket | null = null;

  subscribe<TData>(
    topic: string,
    handler: RealtimeHandler<TData>,
    onSubscribed?: () => void
  ): () => void {
    if (typeof window === "undefined") {
      return () => undefined;
    }

    let topicHandlers = this.handlersByTopic.get(topic);
    const isNewTopic = !topicHandlers;
    if (!topicHandlers) {
      topicHandlers = new Map();
      this.handlersByTopic.set(topic, topicHandlers);
    }

    const handlerId = this.nextHandlerId++;
    topicHandlers.set(handlerId, {
      onEvent: handler as RealtimeHandler,
      onSubscribed,
    });

    this.ensureSocket();
    if (isNewTopic && this.socket?.readyState === WebSocket.OPEN) {
      this.sendSubscribe(topic);
    }

    let cleanedUp = false;
    return () => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;

      const currentHandlers = this.handlersByTopic.get(topic);
      currentHandlers?.delete(handlerId);
      if (currentHandlers && currentHandlers.size > 0) {
        return;
      }

      this.handlersByTopic.delete(topic);
      this.send({ op: "unsubscribe", topic });

      if (this.handlersByTopic.size === 0) {
        this.closeIdleSocket();
      }
    };
  }

  resubscribe(topic: string): void {
    if (!this.handlersByTopic.has(topic)) {
      return;
    }
    this.sendSubscribe(topic);
  }

  /**
   * Drop the current connection and, if any topics are still subscribed,
   * immediately reconnect. Call this when the authenticated identity changes
   * (login/logout): the gateway authenticates the socket from the access-token
   * cookie at handshake and never re-auths, so the principal only changes on a
   * fresh connection. Topic registrations are kept (they re-subscribe with the
   * new principal) and replay cursors are kept (no events missed or duplicated).
   */
  reset(): void {
    if (typeof window === "undefined") {
      return;
    }

    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    this.stopHeartbeat();

    const socket = this.socket;
    this.socket = null;
    if (socket) {
      // Detach handlers so the stale socket's close does not schedule its own
      // reconnect; reset owns the reconnect decision below.
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      socket.close();
    }

    if (this.handlersByTopic.size > 0) {
      this.ensureSocket();
    } else {
      useRealtimeStore.getState().setConnectionState("idle");
    }
  }

  /**
   * Publish an ephemeral frame to a topic (e.g. a live-drag overlay). Fire and
   * forget: silently dropped when the socket is not open, since these frames are
   * transient and losing one is harmless. The server stamps the actor, enforces
   * the topic ACL, and restricts which event types clients may publish.
   */
  publish(topic: string, eventType: string, data: Record<string, unknown>): void {
    if (typeof window === "undefined") {
      return;
    }
    this.send({ op: "publish", topic, event_type: eventType, data });
  }

  /**
   * For a page that has to stay connected while it is hidden: an OBS source of
   * an inactive scene still has to hear the command that shows it. The gateway
   * drops a socket after 60 quiet seconds, and a hidden page's own timers fire
   * once a minute, so the heartbeat and the reconnect run off a worker instead.
   */
  keepAliveWhenHidden(): void {
    if (this.every === backgroundInterval) return;
    this.every = backgroundInterval;
    if (this.heartbeatTimer) this.startHeartbeat();
  }

  private ensureSocket(): void {
    if (this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) {
      return;
    }

    this.clearReconnectTimer();
    useRealtimeStore.getState().setConnectionState(this.reconnectAttempt > 0 ? "reconnecting" : "connecting");

    const socket = new WebSocket(buildRealtimeWebSocketUrl());
    this.socket = socket;

    socket.onopen = () => {
      this.reconnectAttempt = 0;
      useRealtimeStore.getState().setConnectionState("connected");
      for (const topic of this.handlersByTopic.keys()) {
        this.sendSubscribe(topic);
      }
      this.startHeartbeat();
    };

    socket.onmessage = (message) => {
      this.handleMessage(message.data);
    };

    socket.onclose = () => {
      this.socket = null;
      this.stopHeartbeat();
      if (this.handlersByTopic.size > 0) {
        this.scheduleReconnect();
      } else {
        useRealtimeStore.getState().setConnectionState("idle");
      }
    };

    socket.onerror = () => {
      socket.close();
    };
  }

  private handleMessage(rawData: unknown): void {
    if (typeof rawData !== "string") {
      return;
    }

    let frame: ServerRealtimeFrame;
    try {
      frame = JSON.parse(rawData) as ServerRealtimeFrame;
    } catch {
      return;
    }

    if (frame.op === "pong") {
      this.clearPongTimer();
      return;
    }

    if (frame.op === "error") {
      // Surface (don't swallow) a rejected subscription so consumers can react
      // instead of hanging forever. A topic-less protocol error has nowhere to
      // attach, so it stays a console warning.
      if (frame.topic) {
        useRealtimeStore
          .getState()
          .setTopicError(frame.topic, { code: frame.code, message: frame.message });
      }
      if (frame.code === "auth_required") {
        // The gateway distinguishes an anonymous denial (login may grant
        // access) from a genuine forbidden. The socket may only LOOK anonymous
        // though — see recoverAuth.
        this.recoverAuth();
      }
      console.warn("Realtime subscription error", frame);
      return;
    }

    if (frame.op === "subscribed") {
      useRealtimeStore.getState().setLastEventId(frame.topic, frame.cursor);
      // A successful (re)subscribe clears any prior rejection for this topic.
      useRealtimeStore.getState().setTopicError(frame.topic, null);
      const handlers = this.handlersByTopic.get(frame.topic);
      if (handlers) {
        for (const subscription of Array.from(handlers.values())) {
          if (subscription.onSubscribed) {
            this.invokeSubscriber(
              subscription.onSubscribed,
              frame.topic,
              "subscription confirmation",
            );
          }
        }
      }
      return;
    }

    if (frame.op !== "event") {
      return;
    }

    this.dispatchEvent(frame);
  }

  // The gateway authenticates a socket from the access cookie present at the
  // handshake and closes it at that token's exp, so a reconnect regularly lands
  // while the cookie is expired or gone (throttled background tab, page load
  // racing the first refresh, a network blip). That socket is anonymous even
  // though the session is alive, and prompting login there is what made users
  // think they were being logged out every few minutes. Refresh if needed and
  // re-handshake; prompt only when the session is dead or the re-handshake is
  // still anonymous.
  //
  // Only a viewer the app believes is signed in has a session to recover or to
  // lose. A visitor who never signed in asked for no sign-in: a members-only
  // topic on a public page (a mix board's workspace invalidations) stays a
  // rejected topic its consumer can see, with no refresh and no prompt.
  private recoverAuth(): void {
    if (useAuthProfileStore.getState().status === "anonymous") {
      return;
    }
    if (this.authRecovery) {
      return; // every rejected topic reports at once
    }
    if (this.socket !== null && this.socket === this.recoveredSocket) {
      promptSignIn();
      return;
    }
    this.authRecovery = (async () => {
      const token = await getAccessTokenCookie();
      const outcome = isExpiredOrNearExpiry(token) ? (await refreshAccessToken()).status : "refreshed";
      if (outcome === "refreshed") {
        this.reset();
        this.recoveredSocket = this.socket;
      } else if (outcome === "unauthenticated") {
        promptSignIn();
      }
      // "error" is transient: keep the session, the topic error stays surfaced.
    })().finally(() => {
      this.authRecovery = null;
    });
  }

  private dispatchEvent(frame: EventFrame): void {
    useRealtimeStore.getState().setLastEventId(frame.topic, frame.event.event_id);
    const handlers = this.handlersByTopic.get(frame.topic);
    if (!handlers) {
      return;
    }

    for (const subscription of Array.from(handlers.values())) {
      this.invokeSubscriber(
        () => subscription.onEvent(frame.event),
        frame.topic,
        "event",
      );
    }
  }

  private invokeSubscriber(
    callback: () => void,
    topic: string,
    callbackType: string,
  ): void {
    try {
      callback();
    } catch (error) {
      console.error(`Realtime ${callbackType} subscriber failed for ${topic}`, error);
    }
  }

  private sendSubscribe(topic: string): void {
    // Request catch-up replay only after a snapshot or prior event seeded a
    // cursor for this topic. A fresh page without a baseline stays live-only, so
    // it does not replay the entire persisted backlog into redundant refetches.
    const afterEventId = useRealtimeStore.getState().lastEventIdByTopic[topic];
    this.send({
      op: "subscribe",
      topic,
      ...(afterEventId !== undefined ? { after_event_id: afterEventId } : {})
    });
  }

  private send(frame: ClientRealtimeFrame): void {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return;
    }
    this.socket.send(JSON.stringify(frame));
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    useRealtimeStore.getState().setConnectionState("reconnecting");
    const backoff = Math.min(
      RECONNECT_BASE_MS * 2 ** this.reconnectAttempt,
      RECONNECT_MAX_MS
    );
    const delay = backoff * (0.5 + Math.random() * 0.5);
    this.reconnectAttempt += 1;
    this.reconnectTimer = this.every(delay, () => {
      this.clearReconnectTimer();
      this.ensureSocket();
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = this.every(HEARTBEAT_INTERVAL_MS, () => {
      this.send({ op: "ping" });
      this.clearPongTimer();
      this.pongTimer = this.every(PONG_TIMEOUT_MS, () => {
        this.clearPongTimer();
        this.socket?.close();
      });
    });
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      this.heartbeatTimer();
      this.heartbeatTimer = null;
    }
    this.clearPongTimer();
  }

  private clearPongTimer(): void {
    if (this.pongTimer) {
      this.pongTimer();
      this.pongTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      this.reconnectTimer();
      this.reconnectTimer = null;
    }
  }

  private closeIdleSocket(): void {
    this.clearReconnectTimer();
    this.stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    useRealtimeStore.getState().setConnectionState("idle");
  }
}

export const realtimeClient = new RealtimeClient();
