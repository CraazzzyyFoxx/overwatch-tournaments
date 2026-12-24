import { expect, it, vi } from "vitest";

import { castLayerPath } from "@/lib/cast/scenes";

import CastScenePage from "./page";

vi.mock("./SceneScreen", () => ({ SceneScreen: () => null }));

const open = (community: string, scene: string, query: Record<string, string | string[]> = {}) =>
  CastScenePage({ params: Promise.resolve({ community, scene }), searchParams: Promise.resolve(query) });

it("draws nothing for a wrong address: a thrown notFound() would put the site's 404 page on air", async () => {
  expect(await open("gnc", "match")).toBeNull();
  expect(await open("0", "match")).toBeNull();
  expect(await open("9", "matches")).toBeNull();
  expect(await open("9", "bracket", { tournament: "winter" })).toBeNull();
  expect(await open("9", "bracket", { layer: "" })).toBeNull();
});

it("opens a scene, and a layer by the address we hand out", async () => {
  expect((await open("9", "match"))?.props).toEqual({ workspaceId: 9, scene: "match", layer: null, tournamentId: null });
  const url = new URL(castLayerPath(9, "bracket", "bracket", 72), "https://owt.test");
  expect((await open("9", "bracket", Object.fromEntries(url.searchParams)))?.props).toEqual({
    workspaceId: 9,
    scene: "bracket",
    layer: "bracket",
    tournamentId: 72
  });
});
