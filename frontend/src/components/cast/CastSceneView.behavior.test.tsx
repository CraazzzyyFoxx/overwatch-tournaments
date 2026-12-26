// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CastPlate } from "@/hooks/cast/useCastBanner";
import type { CastData } from "@/hooks/cast/useCastData";
import ru from "@/i18n/messages/ru.json";
import { buildSampleCastData } from "@/lib/cast/sample";
import { castPalette, inkOn } from "@/lib/cast/palette";
import { createLayer } from "@/lib/cast/layer-factory";
import { BLANK_DOCUMENT } from "@/lib/cast/template";
import type {
  CastAsset,
  CastBox,
  CastBracketLayer,
  CastLayer,
  CastStyleDocument,
  CastTextLayer
} from "@/types/cast.types";

import { CastSceneView } from "./CastSceneView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const START = Date.parse("2026-01-01T12:00:00Z");
const box: CastBox = {
  fill: "#ff0000",
  fill_to: null,
  angle: 90,
  radius: 0,
  lean: "none",
  fade: "none",
  fade_size: 45,
  mirror: false
};
const nothing: CastData = {
  workspace: { id: 5, name: "GNC", logoUrl: null, color: null },
  tournament: null,
  stage: "",
  match: null,
  next: null,
  bracket: null,
  result: null,
  draft: null,
  casters: [],
  teams: [],
  pauseUntil: null
};

let root: Root;
let host: HTMLElement;
const draw = (layers: CastLayer[], data: CastData, size?: { w: number; h: number }, assets: CastAsset[] = []) =>
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
        <CastSceneView
          scene={{ background: null, backdrop: null, layers }}
          document={BLANK_DOCUMENT}
          assets={assets}
          data={data}
          size={size}
        />
      </NextIntlClientProvider>
    )
  );
/** The layers on the canvas. */
const drawn = () => host.querySelector("style")!.nextElementSibling!.children;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: Object.assign(new EventTarget(), { ready: Promise.resolve() })
  });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

it("leaves no empty plate where a layer has nothing to show", () => {
  draw(
    [
      createLayer("text", { id: "text", text: "{timer}", box }),
      createLayer("media", { id: "media", asset_id: 9, box }),
      createLayer("picture", { id: "picture", source: "cover", box }),
      createLayer("bans", { id: "bans", box }),
      createLayer("series", { id: "series", box }),
      createLayer("board", { id: "board", box }),
      createLayer("roster", { id: "roster", box }),
      createLayer("bracket", { id: "bracket", box }),
      createLayer("sponsors", { id: "sponsors", box })
    ],
    nothing
  );
  expect(drawn()).toHaveLength(0);
});

it("draws a shape, which is nothing but its plate", () => {
  draw([createLayer("shape", { id: "shape", box })], nothing);
  expect(drawn()).toHaveLength(1);
});

it("takes the plate of a timer away with the timer, and shows the right time the moment the page is seen", () => {
  draw([createLayer("text", { id: "timer", text: "{timer}", box })], { ...nothing, pauseUntil: START + 300_000 });
  expect(drawn()[0].textContent).toBe("5:00");

  // Hidden: the clock went on, the page's timers did not.
  vi.setSystemTime(START + 200_000);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(drawn()[0].textContent).toBe("1:40");

  vi.setSystemTime(START + 301_000);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(drawn()).toHaveLength(0);
});

const sample = buildSampleCastData({
  workspace: null,
  maps: [],
  heroes: [],
  metadata: null,
  grid: null,
  until: START,
  t: ((key: string) => key) as never,
  roundLabel: (round) => `Round ${round}`
});

it("draws nothing in a team's colour while there is no match, text included", () => {
  const event = createLayer("text", { id: "event", text: "Winter Cup" }) as CastTextLayer;
  const layers: CastLayer[] = [
    createLayer("shape", { id: "one", box: { ...box, fill: "a-plate" } }),
    createLayer("shape", { id: "two", box: { ...box, fill_to: "b" } }),
    { ...event, style: { ...event.style, color: "a-body" } },
    createLayer("shape", { id: "three", box: { ...box, fill: "event-plate" } })
  ];
  draw(layers, nothing);
  expect(drawn()).toHaveLength(1);
  draw(layers, sample);
  expect(drawn()).toHaveLength(4);
});

it("draws one layer alone in a canvas of its own size", () => {
  draw([createLayer("shape", { id: "shape", x: 0, y: 0, w: 640, h: 360, box })], nothing, { w: 640, h: 360 });
  const canvas = host.querySelector("style")!.nextElementSibling as HTMLElement;
  expect([canvas.style.width, canvas.style.height]).toEqual(["640px", "360px"]);
});

const bracketLayer = (patch: Partial<CastBracketLayer> = {}) =>
  ({ ...createLayer("bracket", { id: "bracket" }), ...patch }) as CastBracketLayer;
const rowsOf = (match: number) =>
  [...host.querySelectorAll(`[data-match-id="${match}"] [data-part="row"]`)].map((row) => row.textContent);

it("shows the caster's score of the match on air in the bracket, and the bracket's own of the others", () => {
  draw([bracketLayer()], { ...sample, match: { ...sample.match!, score: { a: 3, b: 2 } } });
  expect(rowsOf(7)).toEqual(["Comet3", "Falcon2"]);
  expect(rowsOf(1)).toEqual(["Comet2", "Drift0"]);
});

it("marks the match after the break and leaves its score as the bracket has it", () => {
  const { bracket, match } = sample;
  draw([bracketLayer()], {
    ...sample,
    match: { ...match!, upNext: true, score: { a: 9, b: 9 } },
    bracket: { ...bracket!, air: { encounterId: null, nextEncounterId: 7 } }
  });
  expect(host.querySelector("[data-air]")?.getAttribute("data-air")).toBe("nextOnAir");
  expect(rowsOf(7)).toEqual(["Comet2", "Falcon2"]);
});

const tables: CastData = (() => {
  const row = (teamId: number, name: string, points: number) => ({
    teamId,
    position: teamId,
    name,
    record: "1–0–1",
    points,
    pictureUrl: null
  });
  return {
    ...sample,
    bracket: {
      ...sample.bracket!,
      layout: null,
      groups: [
        { id: 1, name: "Группа A", rows: [row(1, "Comet", 2.5), row(3, "Pixel", 1)] },
        { id: 2, name: "Группа B", rows: [row(2, "Falcon", 2)] }
      ]
    }
  };
})();

it("turns the pages of the teams without motion too, but not in a still picture", () => {
  const teams = Array.from({ length: 60 }, (_, id) => ({
    id,
    name: `Team ${id}`,
    players: [1, 2, 3, 4, 5].map((player) => ({ id: id * 10 + player, name: `Player ${player}`, roleIconUrl: null }))
  }));
  const layer = createLayer("teams", { id: "teams", x: 0, y: 0, w: 1800, h: 800 });
  const show = (still: boolean) =>
    act(() =>
      root.render(
        <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
          <CastSceneView
            scene={{ background: null, backdrop: null, layers: [layer] }}
            document={{ ...BLANK_DOCUMENT, motion: false }}
            assets={[]}
            data={{ ...nothing, teams }}
            still={still}
          />
        </NextIntlClientProvider>
      )
    );
  const first = () => host.querySelector('[data-part="team"]')!.textContent;
  show(true);
  act(() => void vi.advanceTimersByTime(60_000));
  expect(first()).toContain("Team 0");
  show(false);
  act(() => void vi.advanceTimersByTime(10_000));
  expect(first()).not.toContain("Team 0");
});

it("draws the tables of a stage without a bracket, the two teams told apart", () => {
  draw([bracketLayer()], tables);
  expect([...host.querySelectorAll('[data-part="round"]')].map((name) => name.textContent)).toEqual(["Группа A", "Группа B"]);
  const rows = [...host.querySelectorAll<HTMLElement>('[data-part="row"]')];
  expect(rows.map(({ dataset, textContent }) => [dataset.side, textContent])).toEqual([
    ["a", "1Comet1–0–12,5"],
    [undefined, "3Pixel1–0–11"],
    ["b", "2Falcon1–0–12"]
  ]);
});

const own = { live_color: "#fff3d6", rounds_color: "#a0ffa0", live_asset_id: 4 } as const;
const plate = { id: 4, kind: "image", url: "https://cdn.example/plate.png" } as CastAsset;
const colorOf = (element: Element) =>
  element.closest<HTMLElement>('[style*="color:"]')?.style.color ?? null;
/** The innermost element that holds a text. */
const saying = (text: string) => [...host.querySelectorAll("*")].findLast((element) => element.textContent === text)!;

it("writes rounds and the match on air on its own picture in their own colours, in the tree", () => {
  draw([bracketLayer(own)], sample, undefined, [plate]);
  const { style } = host.querySelector<HTMLElement>('[style*="--cast-ink"]')!;
  expect(style.getPropertyValue("--cast-live-ink")).toBe("#fff3d6");
  expect(style.getPropertyValue("--cast-rounds-ink")).toBe("#a0ffa0");
  expect(style.getPropertyValue("--cast-ink")).toBe("#ffffff");
});

it("does the same in the tables: names and captions on the scene, the two teams on the picture", () => {
  draw([bracketLayer(own)], tables, undefined, [plate]);
  expect(["Группа A", "Очки", "Comet", "2,5", "Pixel"].map((text) => colorOf(saying(text)))).toEqual([
    "#a0ffa0",
    "#a0ffa0",
    "#fff3d6",
    "#fff3d6",
    "#ffffff"
  ]);
});

it("keeps names and scores inside the rows of a card, whatever size the style asks for", () => {
  const layer = bracketLayer();
  draw([{ ...layer, style: { ...layer.style, size: 600 } }], sample);
  const size = parseFloat(host.querySelector<HTMLElement>('[style*="--cast-ink"]')!.style.getPropertyValue("--cast-size"));
  // The line of a name is 1.3 of its size, a row of a card 30 high.
  expect(size * 1.3).toBeLessThanOrEqual(30.01);
  expect(size).toBeGreaterThan(20);
});

it("names the stage without a match and without the bracket", () => {
  draw([createLayer("text", { id: "stage", text: "{stage}", box })], { ...nothing, stage: "Плей-офф" });
  expect(drawn()[0].textContent).toBe("Плей-офф");
});

describe("motion", () => {
  const match = sample.match!;
  const games = [1, 2, 3].map((position) => ({
    ...match.games[0],
    position,
    mapId: position,
    mapName: `Map ${position}`,
    mapUrl: null,
    state: position === 1 ? ("current" as const) : ("planned" as const),
    score: null,
    winner: null,
    bans: { a: [], b: [] }
  }));
  const before: CastData = { ...sample, match: { ...match, score: { a: 0, b: 1 }, games } };
  /** The left team wins the first map; the right one bans on the second. */
  const after: CastData = {
    ...before,
    match: {
      ...before.match!,
      score: { a: 1, b: 1 },
      games: [
        { ...games[0], state: "done", winner: "a" },
        { ...games[1], state: "current", bans: { a: [], b: [{ id: 3, name: "Kiriko", imageUrl: null }] } },
        games[2]
      ]
    }
  };
  const plate: CastPlate = { id: 1, title: "CryZz", detail: "3 kills", teamId: 2, heroUrl: null, until: START + 8000 };
  const layers: CastLayer[] = [
    createLayer("text", { id: "score", text: "{score_a}" }),
    createLayer("text", { id: "map", text: "{map}" }),
    createLayer("text", { id: "timer", text: "{timer}" }),
    createLayer("bans", { id: "bans", side: "b" }),
    createLayer("series", { id: "series" }),
    createLayer("board", { id: "board" }),
    createLayer("banner", { id: "banner" })
  ];
  interface Shown {
    data: CastData;
    plate?: CastPlate | null;
    style?: CastStyleDocument;
    still?: boolean;
    own?: CastLayer[];
  }
  const show = ({ data, plate: shown = null, style = BLANK_DOCUMENT, still, own = layers }: Shown) =>
    act(() =>
      root.render(
        <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
          <CastSceneView
            scene={{ background: null, layers: own }}
            document={style}
            assets={[]}
            data={data}
            plate={shown}
            still={still}
          />
        </NextIntlClientProvider>
      )
    );
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const moving = () =>
    [...host.querySelectorAll<HTMLElement>('[style*="owt-cast-"]')].map(
      (element) => /owt-cast-([a-z-]+)/.exec(element.style.animation)![1]
    );
  const count = (name: string) => moving().filter((move) => move === name).length;
  const plates = () => [...host.querySelectorAll<HTMLElement>('[data-part="plate"]')];
  const finish = (element: Element) =>
    act(() => void element.dispatchEvent(new Event("animationend", { bubbles: true })));
  const hide = (hidden: boolean) => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
  };
  afterEach(() => void vi.restoreAllMocks());

  it("moves what has changed, and nothing else", async () => {
    show({ data: before });
    await pass(1500);
    expect(moving()).toEqual([]);

    show({ data: after, plate });
    expect(count("roll-in")).toBe(1);
    expect(count("roll-out")).toBe(1);
    // The name of the map in the text; in the strip and on the board every map keeps its own.
    expect(count("fade-in")).toBe(1);
    expect(count("drop")).toBe(2);
    // The won map and the strike of the ban: in the strip and on the board, in the bans and on the board.
    expect(count("wipe")).toBe(4);
    expect(count("slide-in")).toBe(1);

    // The same picture again starts nothing anew.
    [...host.querySelectorAll('[style*="roll-in"], [style*="fade-in"], [style*="slide-in"]')].forEach(finish);
    show({ data: { ...after }, plate });
    expect(count("roll-in") + count("roll-out") + count("fade-in") + count("slide-in")).toBe(0);
    expect(drawn()[0].textContent).toBe("1");
  });

  it("never moves a clock", async () => {
    show({ data: { ...before, pauseUntil: START + 300_000 } });
    await pass(3000);
    expect(host.textContent).toContain("4:57");
    expect(moving()).toEqual([]);
  });

  it("lets the plate slide out, and only then takes it away", async () => {
    show({ data: before, plate });
    await pass(1500);
    expect(moving()).toEqual([]);
    show({ data: before });
    expect(moving()).toEqual(["slide-out"]);
    expect(plates()).toHaveLength(1);
    finish(plates()[0]);
    expect(plates()).toHaveLength(0);
  });

  it("keeps still on the first picture, for another match, for sides that changed places and for another style", async () => {
    show({ data: before });
    show({ data: after, plate });
    expect(moving()).toEqual([]);

    await pass(1500);
    const other = { ...before, match: { ...before.match!, encounterId: 99 } };
    show({ data: other });
    expect(moving()).toEqual([]);

    await pass(1500);
    const { a, b } = other.match.teams;
    show({ data: { ...other, match: { ...other.match, teams: { a: b, b: a }, score: { a: 1, b: 0 } } } });
    expect(moving()).toEqual([]);

    show({ data: before });
    await pass(1500);
    show({ data: after, style: { ...BLANK_DOCUMENT } });
    expect(moving()).toEqual([]);
  });

  it("simply has what changed while the page was hidden", async () => {
    show({ data: before, plate });
    await pass(1500);
    hide(true);
    show({ data: after });
    hide(false);
    expect(moving()).toEqual([]);
    expect(plates()).toHaveLength(0);
    // What a hidden page had put off comes right after.
    show({ data: before });
    expect(moving()).toEqual([]);
    await pass(1500);
    show({ data: after });
    expect(moving()).not.toEqual([]);
  });

  it("drops a move the page was hidden in", async () => {
    show({ data: before, plate });
    await pass(1500);
    show({ data: after });
    expect(plates()).toHaveLength(1);
    hide(true);
    expect(plates()).toHaveLength(0);
    expect(moving()).toEqual([]);
  });

  it.each(["style", "still", "reduced"])("is off by %s", async (off) => {
    if (off === "reduced") {
      vi.spyOn(window, "matchMedia").mockReturnValue({
        matches: true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      } as never);
    }
    const how = { style: { ...BLANK_DOCUMENT, motion: off !== "style" }, still: off === "still" };
    show({ data: before, ...how });
    await pass(1500);
    show({ data: after, plate, ...how });
    expect(moving()).toEqual([]);
    expect(plates()).toHaveLength(1);
    show({ data: after, ...how });
    expect(plates()).toHaveLength(0);
  });

  it("wears the colour of its team, else the event's, unless the layer has a fill of its own", () => {
    const { a, b } = match.teams;
    const palette = castPalette(BLANK_DOCUMENT.colors, { a: a.captainHeroColor, b: b.captainHeroColor, event: null });
    const look = () => {
      const [element] = plates();
      return [element.style.background, colorOf(saying("CryZz"))];
    };
    show({ data: before, plate });
    expect(look()).toEqual([palette.b.main, inkOn(palette.b.main, palette.b.main)]);
    show({ data: before, plate: { ...plate, teamId: 1 } });
    expect(look()[0]).toBe(palette.a.main);
    show({ data: before, plate: { ...plate, teamId: 77 } });
    expect(look()[0]).toBe(palette.event.main);
    // A deleted team has no id, which is not the same as a plate about nobody.
    const orphan = { ...match.teams, a: { ...a, teamId: null } };
    show({ data: { ...before, match: { ...before.match!, teams: orphan } }, plate: { ...plate, teamId: null } });
    expect(look()[0]).toBe(palette.event.main);

    const own = createLayer("banner", { id: "own", fill: "#102030" });
    show({ data: before, plate, own: [{ ...own, style: { ...own.style, color: "#ffeedd" } }] });
    expect(look()).toEqual(["#102030", "#ffeedd"]);
  });

  it("takes the portrait when it comes, without moving again", async () => {
    show({ data: before });
    await pass(1500);
    show({ data: before, plate });
    finish(plates()[0]);
    const [element] = plates();
    show({ data: before, plate: { ...plate, heroUrl: "https://cdn.example/anran.png" } });
    expect(plates()).toEqual([element]);
    expect(element.children).toHaveLength(2);
    expect(moving()).toEqual([]);
  });
});
