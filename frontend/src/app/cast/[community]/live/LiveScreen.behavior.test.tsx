// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CastSource } from "@/hooks/cast/useCastData";
import ru from "@/i18n/messages/ru.json";
import type { CastScene, CastState, CastStyleDocument } from "@/types/cast.types";

import { LiveScreen } from "./LiveScreen";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const page = vi.hoisted(() => ({
  event: (_event: { event_type: string; data: unknown }) => {},
  getState: vi.fn(),
  reportObs: vi.fn(() => () => undefined),
  isObsOutputOn: vi.fn(),
  hasRealStage: false
}));
vi.mock("@/services/realtime.service", () => ({
  realtimeClient: {
    keepAliveWhenHidden: () => undefined,
    subscribe: (_topic: string, onEvent: typeof page.event) => {
      page.event = onEvent;
      return () => undefined;
    }
  }
}));
vi.mock("@/services/cast.service", () => ({ default: { getState: page.getState, reportObs: vi.fn() } }));
vi.mock("@/services/workspace.service", () => ({ default: { getById: vi.fn().mockResolvedValue({ id: 5 }) } }));
vi.mock("@/lib/cast/obs", () => ({
  reportObs: page.reportObs,
  isObsOutputOn: page.isObsOutputOn,
  OBS_OUTPUT_STARTS: ["obsStreamingStarting"],
  saveObsReplay: vi.fn(),
  watchObsTransition: () => () => undefined
}));
vi.mock("@/hooks/cast/useCastBanner", () => ({ useCastBanner: () => null }));
vi.mock("@/hooks/cast/useCastData", async (original) => ({
  ...(await original<object>()),
  useCastData: ({ encounterId }: CastSource) => ({ data: { match: encounterId && { encounterId } } }),
  useSampleCastData: () => ({ data: { match: { encounterId: "sample" } } })
}));
vi.mock("@/components/cast/CastSceneView", () => ({
  CastSceneView: ({
    scene,
    document: { scenes },
    data
  }: {
    scene: CastScene;
    document: CastStyleDocument;
    data: { match: { encounterId: number } | null };
  }) => (
    <i>{`${Object.entries(scenes).find(([, own]) => own === scene)?.[0]} of ${data.match?.encounterId ?? "nobody"}`}</i>
  )
}));
/** What the stage is asked to show; it keeps the scene before it, as the real one does while it changes them. */
vi.mock("@/components/cast/live/Stage", async (original) => {
  const { Stage: RealStage } = await original<typeof import("@/components/cast/live/Stage")>();
  type Props = Parameters<typeof RealStage<string>>[0];
  const Asked = ({ show, children }: Props) => {
    const [[before, now], setShown] = useState<[string | null, string | null]>([null, show]);
    if (show !== now) setShown([now, show]);
    return [before, show].map((name) => (name ? <p key={name}>{children(name, () => undefined)}</p> : null));
  };
  return { Stage: (props: Props) => (page.hasRealStage ? <RealStage {...props} /> : <Asked {...props} />) };
});

const at = (hours: number) => new Date(Date.UTC(2026, 0, 2, hours)).toISOString();
const state = (revision: number, overrides: Partial<CastState> = {}): CastState => ({
  workspace_id: 5,
  revision,
  tournament_id: 72,
  encounter_id: 1,
  next_encounter_id: 2,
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
  theme: "sunset",
  style_id: null,
  style_revision: null,
  server_time: at(12),
  ...overrides
});

let root: Root;
let host: HTMLElement;
const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
async function open(first: CastState) {
  page.getState.mockResolvedValue(first);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="ru" timeZone="UTC" messages={ru}>
          <LiveScreen workspaceId={5} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await flush();
}
async function publish(data: CastState) {
  act(() => page.event({ event_type: "cast.updated", data }));
  await flush();
}
const shown = () => [...host.querySelectorAll("i")].map((scene) => scene.textContent);

beforeEach(() => {
  page.isObsOutputOn.mockResolvedValue(false);
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete window.obsstudio;
  Reflect.deleteProperty(document, "hidden");
  page.hasRealStage = false;
});

it("shows what the panel asks for; the scene on its way out keeps its own match", async () => {
  await open(state(1, { scene: "result", scene_command: 1, scene_at: at(11) }));
  expect(shown()).toEqual(["result of 1"]);
  await publish(state(2, { scene: "rosters", scene_command: 2, scene_at: at(12), encounter_id: 2 }));
  expect(shown()).toEqual(["result of 1", "rosters of 2"]);
  await publish(state(3, { scene: null, scene_command: 2, scene_at: at(12), encounter_id: 2 }));
  expect(shown()).toEqual(["rosters of 2"]);
});

it("does not begin with the scene of yesterday until it is asked for again", async () => {
  await open(state(1, { scene: "pause", scene_command: 7, scene_at: at(-3) }));
  expect(shown()).toEqual([]);
  await publish(state(2, { scene: "pause", scene_command: 8, scene_at: at(12) }));
  expect(shown()).toEqual(["pause of 1"]);
});

it("shows an example the first time it is in an OBS, until the caster presses something", async () => {
  window.obsstudio = {} as typeof window.obsstudio;
  await open(state(1));
  expect(page.reportObs).toHaveBeenCalledWith(window.obsstudio, 5, expect.any(Function), true);
  expect(shown()).toEqual(["soon of sample"]);
  await publish(state(2, { scene: "match", scene_command: 1, scene_at: at(12) }));
  expect(shown()).toEqual(["match of 1"]);

  await act(async () => root.render(null));
  await open(state(3));
  expect(shown()).toEqual([]);
});

it.each([
  ["OBS is on air already", true, true],
  ["it is open in a browser", false, false]
])("shows no example when %s", async (_case, inObs, isOn) => {
  if (inObs) window.obsstudio = {} as typeof window.obsstudio;
  page.isObsOutputOn.mockResolvedValue(isOn);
  await open(state(1));
  expect(shown()).toEqual([]);
});

it("ends the example when the stream starts", async () => {
  window.obsstudio = {} as typeof window.obsstudio;
  await open(state(1));
  expect(shown()).toEqual(["soon of sample"]);
  act(() => void window.dispatchEvent(new Event("obsStreamingStarting")));
  // At once, and not with a transition the viewers would see: the stage it was on is gone.
  expect(shown()).toEqual([]);
  await publish(state(3, { scene: "soon", scene_command: 1, scene_at: at(12) }));
  expect(shown()).toEqual(["soon of 1"]);
});

it.each([
  ["in the middle of it", false],
  ["while the first scene of the caster is on its way", true]
])("has no example on the real stage once OBS goes on air %s", async (_case, isPressed) => {
  page.hasRealStage = true;
  // A page nobody sees changes at once: that is how the example gets on without waiting for its transition.
  let isHidden = true;
  Object.defineProperty(document, "hidden", { get: () => isHidden, configurable: true });
  Object.defineProperty(document, "fonts", { value: { ready: Promise.resolve() }, configurable: true });
  window.obsstudio = {} as typeof window.obsstudio;
  await open(state(1));
  expect(host.querySelector("i")!.parentElement!.style.visibility).toBe("");
  expect(shown()).toEqual(["soon of sample"]);
  isHidden = false;
  if (isPressed) await publish(state(2, { scene: "match", scene_command: 1, scene_at: at(12) }));
  act(() => void window.dispatchEvent(new Event("obsStreamingStarting")));
  expect(shown()).toEqual(isPressed ? ["match of 1"] : []);
});

it("does not touch the scene that is on when the stream starts", async () => {
  window.obsstudio = {} as typeof window.obsstudio;
  await open(state(1, { scene: "match", scene_command: 1, scene_at: at(12) }));
  const scene = host.querySelector("p");
  act(() => void window.dispatchEvent(new Event("obsStreamingStarting")));
  expect(host.querySelector("p")).toBe(scene);
  expect(shown()).toEqual(["match of 1"]);
});
