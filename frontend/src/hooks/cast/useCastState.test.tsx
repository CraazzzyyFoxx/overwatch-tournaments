// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/error";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import type { CastState } from "@/types/cast.types";

import { castSourceOf } from "./useCastData";
import { pinCastState, useCastState, type ReceivedCastState } from "./useCastState";
import { useCastStyle, type CastSceneStyle } from "./useCastStyle";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  event: (_event: { event_type: string; data: unknown }) => {},
  confirm: () => {},
  getState: vi.fn(),
  getCurrentStyle: vi.fn()
}));
vi.mock("@/services/realtime.service", () => ({
  realtimeClient: {
    subscribe: (_topic: string, onEvent: typeof api.event, onSubscribed: () => void) => {
      Object.assign(api, { event: onEvent, confirm: onSubscribed });
      return () => undefined;
    }
  }
}));
vi.mock("@/services/cast.service", () => ({
  default: { getState: api.getState, getCurrentStyle: api.getCurrentStyle }
}));

const START = Date.parse("2026-01-01T12:00:00Z");
/** Seconds after the start, by the server. */
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const state = (revision: number, overrides: Partial<CastState> = {}): CastState => ({
  workspace_id: 5,
  revision,
  tournament_id: 72,
  encounter_id: null,
  next_encounter_id: null,
  scene: null,
  scene_command: 0,
  scene_at: null,
  pause_until: null,
  swapped: false,
  marks: [],
  lobby: null,
  next_lobby: null,
  wait_until: null,
  caster_hosts: false,
  banner: null,
  casters: [],
  replay_command: 0,
  theme: null,
  style_id: null,
  style_revision: null,
  server_time: at(0),
  ...overrides
});

let client: QueryClient;
let root: Root;
const onCommand = vi.fn();
const onReplay = vi.fn();
const seen = { state: undefined as ReceivedCastState | undefined, style: null as CastSceneStyle | null };

function Live() {
  const { data } = useCastState(5, { onCommand, onReplay });
  return <output ref={() => void Object.assign(seen, { state: data })} />;
}
function Styled() {
  const { data } = useCastState(5);
  return data ? <Style state={data} /> : null;
}
function Style({ state: current }: Readonly<{ state: CastState }>) {
  const style = useCastStyle(current);
  return <output ref={() => void Object.assign(seen, { style })} />;
}

const flush = (ms = 20) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function mount(node: ReactNode) {
  act(() => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
  await flush();
}
async function publish(data: CastState) {
  act(() => api.event({ event_type: "cast.updated", data }));
  await flush();
}
/** A read that answers when the test says so. */
function pending<T>(mock: ReturnType<typeof vi.fn>) {
  let answer = (_: T) => {};
  mock.mockImplementationOnce(() => new Promise<T>((resolve) => (answer = resolve)));
  return (value: T) => {
    answer(value);
    return flush();
  };
}

beforeEach(() => {
  onCommand.mockReset();
  onReplay.mockReset();
  api.getState.mockReset();
  api.getCurrentStyle.mockReset();
  Object.assign(seen, { state: undefined, style: null });
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  vi.restoreAllMocks();
});

describe("scene commands", () => {
  const command = (number: number, sentAt: number, seenAt: number) =>
    ({ scene: "pause", scene_command: number, scene_at: at(sentAt), server_time: at(seenAt) }) as const;

  it("runs one that came before the first read, once", async () => {
    const answer = pending<CastState>(api.getState);
    await mount(<Live />);
    await publish(state(2, command(1, 0, 0)));
    await answer(state(2, command(1, 0, 1)));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand).toHaveBeenCalledWith(expect.objectContaining({ scene: "pause" }));
  });

  it("does not run what a reloaded source finds in its first read, however fresh", async () => {
    api.getState.mockResolvedValue(state(2, command(1, 0, 3)));
    await mount(<Live />);
    await publish(state(2, command(1, 0, 3)));
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("runs one that only a later read brought, once, and the same scene asked for again", async () => {
    api.getState.mockResolvedValue(state(1));
    await mount(<Live />);
    api.getState.mockResolvedValue(state(2, command(1, 0, 3)));
    act(() => api.confirm());
    await flush();
    expect(onCommand).toHaveBeenCalledTimes(1);
    await publish(state(2, command(1, 0, 3)));
    expect(onCommand).toHaveBeenCalledTimes(1);
    await publish(state(3, command(2, 5, 5)));
    expect(onCommand).toHaveBeenCalledTimes(2);
  });

  it("does not replay an old one: not on opening, not with an unrelated change after a break in the line", async () => {
    api.getState.mockResolvedValue(state(4, command(6, 0, 11)));
    await mount(<Live />);
    await publish(state(9, { ...command(8, 60, 300), marks: [{ position: 1, team_id: 11 }] }));
    expect(onCommand).not.toHaveBeenCalled();
    // The next real press still works.
    await publish(state(10, command(9, 301, 301)));
    expect(onCommand).toHaveBeenCalledTimes(1);
  });
});

describe("replay commands", () => {
  const replay = (revision: number, number: number, seenAt: number) =>
    state(revision, { replay_command: number, server_time: at(seenAt) });

  it("runs each request once, however long nothing had happened before it", async () => {
    api.getState.mockResolvedValue(replay(4, 2, 0));
    await mount(<Live />);
    expect(onReplay).not.toHaveBeenCalled();
    await publish(replay(5, 3, 45));
    await publish(replay(5, 3, 45));
    expect(onReplay).toHaveBeenCalledTimes(1);
    await publish(replay(6, 4, 47));
    await publish(replay(7, 4, 49));
    expect(onReplay).toHaveBeenCalledTimes(2);
  });

  it("does not run what the first news of the state brings, a read or an event", async () => {
    const answer = pending<CastState>(api.getState);
    await mount(<Live />);
    await publish(replay(5, 3, 1));
    await answer(replay(5, 3, 2));
    expect(onReplay).not.toHaveBeenCalled();
  });

  it("runs one a break in the line held back for seconds, and not one that may be older", async () => {
    api.getState.mockResolvedValue(replay(4, 2, 0));
    await mount(<Live />);
    api.getState.mockResolvedValue(replay(6, 3, 9));
    act(() => api.confirm());
    await flush();
    expect(onReplay).toHaveBeenCalledTimes(1);

    // An unrelated change after a long break: the request in it is of nobody knows when.
    await publish(replay(9, 4, 300));
    expect(onReplay).toHaveBeenCalledTimes(1);
  });
});

describe("the state itself", () => {
  it("does not ask again and again for a community that does not exist, only after a failure", async () => {
    api.getState.mockRejectedValue(new ApiError(404, [{ msg: "Workspace not found", code: "not_found" }]));
    await mount(<Live />);
    await flush(1100);
    expect(api.getState).toHaveBeenCalledTimes(1);

    act(() => root.render(null));
    client.clear();
    api.getState.mockReset().mockRejectedValueOnce(new Error("down")).mockResolvedValue(state(1));
    await mount(<Live />);
    await flush(1100);
    expect(seen.state).toMatchObject({ revision: 1 });
  });

  it("pins every state of another tournament to the same empty marks: new ones would redraw the picture for ever", () => {
    const received = { ...state(1), receivedAt: START };
    expect(pinCastState(received, 60).marks).toBe(pinCastState({ ...received }, 60).marks);
  });
  it("does not trust a first read that began before the topic was heard", async () => {
    const before = pending<CastState>(api.getState);
    await mount(<Live />);
    api.getState.mockResolvedValue(state(6, { encounter_id: 2 }));
    act(() => api.confirm());
    await flush();
    await before(state(5, { encounter_id: 1 }));
    expect(seen.state).toMatchObject({ revision: 6, encounter_id: 2 });
  });

  it("does not lengthen the break when an older read lands late", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(START);
    const late = pending<CastState>(api.getState);
    await mount(<Live />);
    await publish(state(7, { pause_until: at(300) }));
    clock.mockReturnValue(START + 10_000);
    await late(state(6));
    expect(castSourceOf(seen.state!).pauseUntil).toBe(START + 300_000);
  });
});

describe("useCastStyle", () => {
  const style = (id: number, revision: number) => ({
    id,
    revision,
    workspace_id: 5,
    name: `Style ${id}`,
    document: { ...TEMPLATE_DOCUMENT, version: 1 as const },
    assets: []
  });

  it("does not keep another style under the key of the one it asked for", async () => {
    // Style 2 was chosen while the read for style 1 was on its way.
    api.getState.mockResolvedValueOnce(state(1, { style_id: 1, style_revision: 1 }));
    api.getState.mockResolvedValue(state(2, { style_id: 2, style_revision: 4 }));
    const second = style(2, 4);
    api.getCurrentStyle.mockResolvedValue(second);
    await mount(<Styled />);
    await flush();
    expect(seen.style).toBe(second);

    const first = style(1, 1);
    api.getCurrentStyle.mockResolvedValue(first);
    await publish(state(3, { style_id: 1, style_revision: 1 }));
    // The refused read is asked again a second later; until then the style before it stays.
    expect(seen.style).toBe(second);
    await flush(1100);
    expect(seen.style).toBe(first);
  });

  it("wears a ready theme without a read, and the tournament's own style over it", async () => {
    api.getState.mockResolvedValue(state(1, { theme: "poster" }));
    await mount(<Styled />);
    expect(seen.style?.document.theme).toBe("poster");
    expect(api.getCurrentStyle).not.toHaveBeenCalled();
    const own = style(1, 1);
    api.getCurrentStyle.mockResolvedValue(own);
    await publish(state(2, { theme: "poster", style_id: 1, style_revision: 1 }));
    expect(seen.style).toBe(own);
  });

  it("holds the last style while the next one is read", async () => {
    api.getState.mockResolvedValue(state(1));
    await mount(<Styled />);
    expect(seen.style?.document).toBe(TEMPLATE_DOCUMENT);
    const answer = pending(api.getCurrentStyle);
    await publish(state(2, { style_id: 1, style_revision: 1 }));
    expect(seen.style?.document).toBe(TEMPLATE_DOCUMENT);
    const next = style(1, 1);
    await answer(next);
    expect(seen.style).toBe(next);
  });
});
