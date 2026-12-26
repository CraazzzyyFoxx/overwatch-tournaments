// @vitest-environment happy-dom
//
// What actually breaks in a chat fed by two sources and gated by a server-side
// verdict: a live event must show up, the SAME message arriving twice (POST
// reply + socket, or a catch-up read) must not double-print, a viewer the room
// refuses must see no trace of the panel, and the three things the `viewer`
// block decides — composer, muted notice, moderation — must follow it.
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { mutationFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
import { encounterChatRoom } from "@/lib/realtime/chat-rooms";
import type { RealtimeEventEnvelope } from "@/types/realtime.types";

import { RoomChat } from "./RoomChat";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getEnvelope = vi.fn();
const postMessage = vi.fn();
const deleteMessage = vi.fn();

vi.mock("@/services/roomChat.service", () => ({
  default: {
    getEnvelope: (...args: unknown[]) => getEnvelope(...args),
    postMessage: (...args: unknown[]) => postMessage(...args),
    deleteMessage: (...args: unknown[]) => deleteMessage(...args),
    setSettings: vi.fn(),
    setMute: vi.fn(),
    clearMute: vi.fn()
  }
}));

/** Topic -> the panel's handler, so a test can push what the hub would. */
const realtimeHandlers = new Map<string, (event: RealtimeEventEnvelope<unknown>) => void>();
vi.mock("@/hooks/useRealtimeTopic", () => ({
  useRealtimeTopic: (topic: string, onEvent: (event: RealtimeEventEnvelope<unknown>) => void) => {
    realtimeHandlers.set(topic, onEvent);
  }
}));
vi.mock("@/hooks/useAuthProfile", () => ({
  useAuthProfile: () => ({ status: "authenticated", user: { id: 42 } })
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { error: vi.fn(), apiError: vi.fn(), success: vi.fn(), info: vi.fn(), dismissFailures: vi.fn() },
  showFailure: vi.fn()
}));

const CHAT = en.chat;
const ROOM = encounterChatRoom(4242);

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    created_at: "2026-09-21T10:00:00Z",
    auth_user_id: 7,
    author_name: "Fox",
    author_role: "home" as const,
    body: "ready?",
    ...overrides
  };
}

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    messages: [message()],
    settings: { spectators_can_read: false },
    viewer: { role: "home", can_write: true, can_moderate: false, muted_until: null },
    mutes: [],
    ...overrides
  };
}

let container: HTMLDivElement;
let root: Root;

/** A tall window opens the panel on arrival, a laptop's leaves it folded. */
function setTallWindow(isTall: boolean) {
  window.matchMedia = (() => ({
    matches: isTall,
    addEventListener() {},
    removeEventListener() {}
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  vi.clearAllMocks();
  realtimeHandlers.clear();
  localStorage.clear();
  setTallWindow(true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function settle(ticks = 3) {
  for (let index = 0; index < ticks; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function render() {
  const client = new QueryClient({
    mutationCache: new MutationCache(mutationFailures),
    defaultOptions: { queries: { retry: false } }
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en}>
          <RoomChat room={ROOM} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await settle();
}

async function push(event: Partial<RealtimeEventEnvelope<unknown>>) {
  await act(async () => {
    realtimeHandlers.get(ROOM.topic)?.({
      event_id: 0,
      event_type: "chat.message",
      schema_version: 1,
      occurred_at: "2026-09-21T10:01:00Z",
      actor_user_id: 42,
      data: message({ id: 2, author_name: "Rabbit", author_role: "away", body: "go" }),
      ...event
    } as RealtimeEventEnvelope<unknown>);
  });
  await settle(1);
}

describe("room chat", () => {
  it("appends a realtime chat.message to the list", async () => {
    getEnvelope.mockResolvedValue(envelope());
    await render();

    expect(document.body.textContent).toContain("ready?");
    expect(document.body.textContent).not.toContain("go");

    await push({});

    expect(document.body.textContent).toContain("go");
    expect(document.body.textContent).toContain("Rabbit");
  });

  it("does not duplicate a message already known by id", async () => {
    getEnvelope.mockResolvedValue(
      envelope({ messages: [message({ id: 9, body: "already here" })] })
    );
    await render();

    // Same id as the history row — the sender's own POST reply, or a catch-up
    // read that overlapped what is already on screen.
    await push({ data: message({ id: 9, body: "already here" }) });

    expect(document.body.textContent?.match(/already here/g)).toHaveLength(1);
  });

  it("removes a row on chat.message_deleted", async () => {
    getEnvelope.mockResolvedValue(envelope());
    await render();
    expect(document.body.textContent).toContain("ready?");

    await push({ event_type: "chat.message_deleted", data: { id: 1 } });

    expect(document.body.textContent).not.toContain("ready?");
  });

  it("renders nothing when the room refuses the viewer", async () => {
    getEnvelope.mockResolvedValue(null);
    await render();

    expect(document.body.textContent).toBe("");
    expect(document.body.querySelector("textarea")).toBeNull();
    expect(document.body.textContent).not.toContain(CHAT.title);
  });

  it("renders nothing, and subscribes to nothing, for a spectator of a room closed to spectators", async () => {
    // What the server answers a watcher of a closed room: the room, closed, with nothing in it -- not a 403.
    getEnvelope.mockResolvedValue(
      envelope({
        messages: [],
        viewer: { role: "spectator", can_write: false, can_moderate: false, muted_until: null }
      })
    );
    await render();

    expect(document.body.textContent).toBe("");
    expect(realtimeHandlers.has(ROOM.topic)).toBe(false);
  });

  it("hides the room from a spectator the moment it closes to spectators", async () => {
    getEnvelope.mockResolvedValue(
      envelope({
        settings: { spectators_can_read: true },
        viewer: { role: "spectator", can_write: false, can_moderate: false, muted_until: null }
      })
    );
    await render();
    expect(document.body.textContent).toContain("ready?");

    await push({ event_type: "chat.visibility_changed", data: { spectators_can_read: false } });

    expect(document.body.textContent).toBe("");
  });

  it("gives a spectator the read-only notice instead of a composer", async () => {
    getEnvelope.mockResolvedValue(
      envelope({
        settings: { spectators_can_read: true },
        viewer: { role: "spectator", can_write: false, can_moderate: false, muted_until: null }
      })
    );
    await render();

    expect(document.body.textContent).toContain("ready?");
    expect(document.body.querySelector("textarea")).toBeNull();
    expect(document.body.textContent).toContain(CHAT.readOnly);
  });

  it("tells a muted viewer when the mute lifts instead of showing a composer", async () => {
    getEnvelope.mockResolvedValue(
      envelope({
        viewer: {
          role: "home",
          can_write: false,
          can_moderate: false,
          muted_until: "2026-09-21T12:00:00Z"
        }
      })
    );
    await render();

    expect(document.body.querySelector("textarea")).toBeNull();
    expect(document.body.textContent).toContain(CHAT.muted.split("{until}")[0].trim());
  });

  it("deletes a message through the service when a moderator asks", async () => {
    getEnvelope.mockResolvedValue(
      envelope({
        viewer: { role: "staff", can_write: true, can_moderate: true, muted_until: null }
      })
    );
    deleteMessage.mockResolvedValue(undefined);
    await render();

    // Moderation lives behind the message's context menu, so the bubble is the
    // trigger — no per-message buttons to find.
    const bubble = document.body.querySelector<HTMLElement>('[data-slot="bubble"]');
    expect(bubble?.textContent).toContain("ready?");

    await act(async () => {
      bubble?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })
      );
    });
    await settle();

    // The menu is portalled, so it is the document that holds it, not the panel.
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (node) => node.textContent?.trim() === CHAT.deleteAction
    );
    expect(item).toBeDefined();

    await act(async () => {
      item?.click();
    });
    await settle();

    expect(deleteMessage).toHaveBeenCalledWith(ROOM, 1);
    expect(document.body.textContent).not.toContain("ready?");
  });

  it.each([
    ["the throttle", new ApiError(429, [{ msg: "slow down", code: "rate_limited" }]), CHAT.throttled],
    ["a mute mid-compose", new ApiError(403, [{ msg: "muted", code: "chat_muted" }]), CHAT.sendMuted],
    ["any other refusal", new ApiError(500, [{ msg: "boom", code: "error" }]), null]
  ])("says %s once and keeps the draft", async (_name, error, reason) => {
    getEnvelope.mockResolvedValue(envelope());
    postMessage.mockRejectedValue(error);
    await render();

    const input = document.body.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "gl hf");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form?.requestSubmit();
    });
    await settle();

    expect(postMessage).toHaveBeenCalledWith(ROOM, "gl hf");
    expect(vi.mocked(notify.error).mock.calls).toEqual(reason ? [[CHAT.sendFailed, { description: reason }]] : []);
    expect(vi.mocked(notify.apiError).mock.calls).toEqual(reason ? [] : [[error, { title: CHAT.sendFailed }]]);
    expect(input.value).toBe("gl hf");
  });
});

describe("a folded room chat", () => {
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLElement>("button")].find((node) =>
      (node.getAttribute("aria-label") ?? node.textContent)?.includes(name)
    );
  const press = (name: string) => act(async () => button(name)?.click());
  const announced = () => document.querySelector('[role="status"]')?.textContent;
  const newMessages = (count: number) => CHAT.unread.replace("{count}", String(count));

  beforeEach(() => setTallWindow(false));

  it("arrives folded on a laptop and counts what others wrote before and after", async () => {
    getEnvelope.mockResolvedValue(
      envelope({ messages: [message(), message({ id: 2, auth_user_id: 42, body: "mine" })] })
    );
    await render();

    expect(document.body.querySelector("textarea")).toBeNull();
    expect(button(CHAT.title)?.textContent).toContain(newMessages(1));

    await push({ data: message({ id: 3, body: "go" }) });

    expect(button(CHAT.title)?.textContent).toContain(newMessages(2));
    expect(announced()).toBe(newMessages(2));
  });

  it("does not count what was read in the open panel, even after a reload", async () => {
    getEnvelope.mockResolvedValue(envelope());
    await render();
    await press(CHAT.title);
    await push({ data: message({ id: 2, body: "go" }) });
    expect(document.body.textContent).toContain("go");
    await press(CHAT.hide);

    expect(button(CHAT.title)?.textContent).toBe(CHAT.title);
    expect(announced()).toBe("");

    act(() => root.unmount());
    root = createRoot(container);
    getEnvelope.mockResolvedValue(
      envelope({ messages: [message(), message({ id: 2 }), message({ id: 3 })] })
    );
    await render();

    expect(button(CHAT.title)?.textContent).toContain(newMessages(1));
  });
});
