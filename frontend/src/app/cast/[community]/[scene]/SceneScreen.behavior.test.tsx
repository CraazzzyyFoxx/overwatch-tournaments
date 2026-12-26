// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CastSource } from "@/hooks/cast/useCastData";
import ru from "@/i18n/messages/ru.json";
import { ApiError } from "@/lib/api/error";
import type { CastPageQuery, Size } from "@/lib/cast/layer-page";
import { createLayer } from "@/lib/cast/layer-factory";
import { BLANK_DOCUMENT } from "@/lib/cast/template";
import type { CastLayer, CastScene, CastSceneKey, CastState } from "@/types/cast.types";

import { SceneScreen } from "./SceneScreen";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const page = vi.hoisted(() => ({
  event: (_event: { event_type: string; data: unknown }) => {},
  getState: vi.fn(),
  getCurrentStyle: vi.fn(),
  reportObs: vi.fn(() => () => undefined),
  switchObsScene: vi.fn(),
  saveObsReplay: vi.fn(),
  source: null as unknown,
  drawn: null as unknown,
  match: true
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
vi.mock("@/services/cast.service", () => ({
  default: { getState: page.getState, getCurrentStyle: page.getCurrentStyle, reportObs: vi.fn() }
}));
vi.mock("@/lib/cast/obs", () => ({
  reportObs: page.reportObs,
  switchObsScene: page.switchObsScene,
  saveObsReplay: page.saveObsReplay,
  watchObsTransition: () => () => undefined
}));
// It reads the hero catalog, and has tests of its own.
vi.mock("@/hooks/cast/useCastBanner", () => ({ useCastBanner: () => null }));
// The renderer and its reads have tests of their own; here it matters what they are asked for.
vi.mock("@/hooks/cast/useCastData", async (original) => ({
  ...(await original<object>()),
  useCastData: (source: unknown) => {
    page.source = source;
    return { data: { match: page.match ? {} : null, bracket: {} } };
  }
}));
vi.mock("@/components/cast/CastSceneView", () => ({
  CastSceneView: (props: { scene: CastScene; size?: Size }) => {
    page.drawn = props;
    return <i data-scene="" />;
  }
}));
vi.mock("@/lib/cast/bracket-window", () => ({ smallestBracketBox: () => ({ w: 1500, h: 900 }) }));

const state = (overrides: Partial<CastState> = {}): CastState => ({
  workspace_id: 5,
  revision: 1,
  tournament_id: 72,
  encounter_id: 1,
  next_encounter_id: 2,
  scene: null,
  scene_command: 0,
  scene_at: null,
  pause_until: null,
  swapped: false,
  marks: [{ position: 1, team_id: 11 }],
  lobby: null,
  next_lobby: null,
  wait_until: null,
  caster_hosts: false,
  banner: null,
  replay_command: 0,
  style_id: 3,
  style_revision: 1,
  server_time: new Date().toISOString(),
  ...overrides
});
const layers: CastLayer[] = [
  createLayer("text", { id: "title", text: "GNC" }),
  createLayer("bracket", { id: "tree", hidden: true })
];
const style = (id: number, own: CastLayer[] = layers) => ({
  id,
  revision: 1,
  workspace_id: 5,
  name: "Own",
  assets: [],
  document: {
    ...BLANK_DOCUMENT,
    scenes: {
      ...BLANK_DOCUMENT.scenes,
      bracket: { background: "#101010" as const, layers: own },
      match: { background: null, layers: own }
    }
  }
});

let client: QueryClient;
let host: HTMLElement;
let root: Root;
const drawn = () => page.drawn as { scene: CastScene; size?: Size } | null;
const source = () => page.source as CastSource;
const isDrawn = () => host.querySelector("[data-scene]") !== null;
/** One read starts the next: in rounds, so that a busy machine does not cut them short. */
async function flush() {
  for (let round = 0; round < 5; round += 1) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
  }
}

async function open(view: Partial<CastPageQuery> = {}, scene: CastSceneKey = "bracket") {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
        <QueryClientProvider client={client}>
          <SceneScreen workspaceId={5} scene={scene} layer={null} tournamentId={null} {...view} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
  await flush();
}

beforeEach(() => {
  Object.assign(page, { source: null, drawn: null, match: true });
  page.getState.mockReset().mockResolvedValue(state());
  page.getCurrentStyle.mockReset().mockResolvedValue(style(3));
  page.reportObs.mockClear();
  page.switchObsScene.mockClear();
  page.saveObsReplay.mockClear();
  Object.assign(window, { obsstudio: {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  client = new QueryClient();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  delete window.obsstudio;
  vi.restoreAllMocks();
});

const press = () =>
  act(() => {
    const now = new Date().toISOString();
    page.event({
      event_type: "cast.updated",
      data: state({ revision: 2, scene: "pause", scene_command: 1, scene_at: now, replay_command: 1, server_time: now })
    });
  });

describe("a whole scene", () => {
  it("draws every layer over its background, reports OBS and switches it", async () => {
    await open();
    expect(drawn()?.scene).toMatchObject({ background: "#101010", layers });
    expect(drawn()?.size).toBeUndefined();
    expect(page.reportObs).toHaveBeenCalledTimes(1);
    press();
    expect(page.switchObsScene).toHaveBeenCalledWith(window.obsstudio, 5, "pause", expect.any(Number));
    expect(page.saveObsReplay).toHaveBeenCalledTimes(1);
  });

  it("says nothing without a match when it is about one", async () => {
    page.match = false;
    await open({}, "match");
    expect(isDrawn()).toBe(false);
  });
});

describe("the bracket between matches", () => {
  it("is about the next match, and about the one on air as soon as there is one", async () => {
    page.getState.mockResolvedValue(state({ encounter_id: null, marks: [] }));
    await open();
    expect(source()).toMatchObject({ encounterId: 2, upNext: true });
    act(() => page.event({ event_type: "cast.updated", data: state({ revision: 2 }) }));
    await flush();
    expect(source().encounterId).toBe(1);
    expect(source().upNext).toBeFalsy();
  });

  it("does not put the next match on the other scenes", async () => {
    page.getState.mockResolvedValue(state({ encounter_id: null, marks: [] }));
    await open({}, "match");
    expect(source()).toMatchObject({ encounterId: null, nextEncounterId: 2 });
  });
});

describe("one layer", () => {
  it("is alone in its window, see-through, even when the scene hides it, and leaves OBS be", async () => {
    await open({ layer: "tree" });
    expect(drawn()?.scene).toMatchObject({
      background: null,
      layers: [{ id: "tree", hidden: false, x: 0, y: 0, w: 1000, h: 600 }]
    });
    expect(drawn()?.scene.layers).toHaveLength(1);
    expect(drawn()?.size).toEqual({ w: 1000, h: 600 });
    press();
    expect(page.reportObs).not.toHaveBeenCalled();
    expect(page.switchObsScene).not.toHaveBeenCalled();
    expect(page.saveObsReplay).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLElement>("[data-scene]")?.closest<HTMLElement>('[style*="fixed"]')?.style.overflowX).toBe("hidden");
  });

  it("does not wait for a match that its own content may not need", async () => {
    page.match = false;
    await open({ layer: "title" }, "match");
    expect(drawn()?.scene.layers).toMatchObject([{ id: "title" }]);
  });

  it("draws nothing for a layer nobody has", async () => {
    await open({ layer: "gone" });
    expect(isDrawn()).toBe(false);
  });
});

describe("a pinned tournament", () => {
  it("shows its own style and no match while another tournament is on air", async () => {
    page.getCurrentStyle.mockResolvedValue(style(8));
    await open({ layer: "tree", tournamentId: 60 });
    expect(page.getCurrentStyle).toHaveBeenCalledWith(5, 60);
    expect(page.getCurrentStyle).toHaveBeenCalledTimes(1);
    expect(source()).toMatchObject({ tournamentId: 60, encounterId: null, nextEncounterId: null, marks: [] });
    expect(isDrawn()).toBe(true);
  });

  it("shows the match on air when it is the tournament's own", async () => {
    await open({ layer: "tree", tournamentId: 72 });
    expect(source()).toMatchObject({ tournamentId: 72, encounterId: 1 });
  });

  it("holds its ended match only until the broadcast goes to another tournament", async () => {
    await open({ layer: "title", tournamentId: 72 }, "match");
    const publish = (next: Partial<CastState>) => {
      act(() => page.event({ event_type: "cast.updated", data: state(next) }));
      return flush();
    };
    await publish({ revision: 2, encounter_id: null, marks: [] });
    expect(source()).toMatchObject({ tournamentId: 72, encounterId: 1, marks: [{ position: 1, team_id: 11 }] });
    await publish({ revision: 3, tournament_id: 60, encounter_id: 9 });
    expect(source()).toMatchObject({ tournamentId: 72, encounterId: null, marks: [] });
    // Nor is the other tournament's ended match its own.
    await publish({ revision: 4, tournament_id: 60, encounter_id: null, marks: [] });
    expect(source()).toMatchObject({ tournamentId: 72, encounterId: null });
  });

  it("takes the picture away once the tournament is hidden, and keeps it through an outage", async () => {
    await open({ layer: "tree", tournamentId: 72 });
    page.getCurrentStyle.mockRejectedValueOnce(new ApiError(503, [{ msg: "rpc unavailable", code: "unavailable" }]));
    act(() => void client.invalidateQueries());
    await flush();
    expect(page.getCurrentStyle).toHaveBeenCalledTimes(2);
    expect(isDrawn()).toBe(true);

    page.getCurrentStyle.mockRejectedValue(new ApiError(404, [{ msg: "Tournament not found", code: "not_found" }]));
    act(() => void client.invalidateQueries());
    await flush();
    expect(isDrawn()).toBe(false);
  });

  it("gives a bracket the room to be read and scrolls to the rest", async () => {
    await open({ layer: "tree", tournamentId: 72 });
    expect(drawn()?.size).toEqual({ w: 1500, h: 900 });
    const frame = host.querySelector<HTMLElement>("[data-scene]")!.closest<HTMLElement>('[style*="fixed"]')!;
    expect([frame.style.overflowX, frame.style.overflowY]).toEqual(["auto", "auto"]);
  });

  it("wears the template when the tournament has no style", async () => {
    page.getCurrentStyle.mockResolvedValue(null);
    await open({ layer: "bracket", tournamentId: 60 });
    expect(drawn()?.scene.layers).toMatchObject([{ type: "bracket", id: "bracket" }]);
  });

  it("draws nothing for a hidden or foreign one, and does not hammer the server", async () => {
    page.getCurrentStyle.mockRejectedValue(new ApiError(404, [{ msg: "Tournament not found", code: "not_found" }]));
    await open({ layer: "tree", tournamentId: 60 });
    expect(isDrawn()).toBe(false);
    expect(page.getCurrentStyle).toHaveBeenCalledTimes(1);
  });
});
