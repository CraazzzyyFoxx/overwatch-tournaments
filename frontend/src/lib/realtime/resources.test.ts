import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  RESOURCE_QUERY_KEYS,
  type RealtimeResource,
  resourceQueryKeys,
} from "@/lib/realtime/resources";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { customGameKeys } from "@/services/custom-game.service";

type Manifest = {
  version: number;
  resources: Record<string, { scope: string }>;
};

function manifest(): Manifest {
  // The manifest lives in the backend tree and is read by path: the point is
  // that the two cannot drift, not that they share a package.
  const path = join(process.cwd(), "..", "backend", "shared", "realtime", "resources.json");
  return JSON.parse(readFileSync(path, "utf-8")) as Manifest;
}

describe("realtime resource registry", () => {
  // The parity gate. A resource published by the backend with no mapping here
  // is a query that silently never refetches — the failure mode is a stale
  // page, which is exactly what this rail exists to prevent.
  it("maps exactly the resources the manifest declares", () => {
    const declared = Object.keys(manifest().resources).sort();
    const mapped = Object.keys(RESOURCE_QUERY_KEYS).sort();

    expect(mapped).toEqual(declared);
  });

  it("keys every tournament resource off the scope id, and the form off the workspace too", () => {
    const keys = resourceQueryKeys(["tournament.registration_form"], 42, { workspaceId: 7 });

    expect(keys).toEqual([["registration-form", 7, 42]]);
  });

  // Before the workspace is known those keys cannot be built at all; emitting
  // a partial key would invalidate an unrelated query.
  it("omits workspace-bound keys until the workspace is known", () => {
    expect(resourceQueryKeys(["tournament.registration_form"], 42)).toEqual([]);
  });

  it("stales the flow graph (public and admin) and the tournament read", () => {
    expect(resourceQueryKeys(["tournament.flow"], 42)).toEqual([
      ["tournament", 42],
      ["tournament", 42, "flow"],
      ["tournament", 42, "predictions"],
      ["tournament", 42, "odds"],
      ["admin", "tournament", 42],
      ["admin", "tournament", 42, "flow"],
    ]);
  });

  // The standings job rewrites the flow's results and publishes one of these two, never `tournament.flow`.
  it("stales the flow's results with the standings they are computed from", () => {
    for (const resource of ["tournament.standings", "tournament.structure"] as const) {
      expect(resourceQueryKeys([resource], 42)).toContainEqual(tournamentQueryKeys.flow(42));
    }
  });

  it("stales the FFA lobbies and the pre-game rules when the tournament's structure moves", () => {
    const keys = resourceQueryKeys(["tournament.structure"], 42);
    expect(keys).toContainEqual(["ffa", 42]);
    // A deleted stage takes its rules with it.
    expect(keys).toContainEqual(tournamentQueryKeys.pickBanRules(42));
  });

  // Numbers left on the page after a prediction opens would be a hint.
  it("stales the title odds with everything that opens or closes a prediction", () => {
    for (const [resource, build] of Object.entries(RESOURCE_QUERY_KEYS)) {
      const keys = build(42, {});
      if (keys.some((key) => key[2] === "predictions")) {
        expect(keys, resource).toContainEqual(tournamentQueryKeys.odds(42));
      }
    }
    expect(resourceQueryKeys(["tournament.odds"], 42)).toEqual([tournamentQueryKeys.odds(42)]);
  });

  // Flow lifecycle publishes `structure`, a confirmed or corrected result `standings`.
  it("stales the community's all-time predictions when a tournament settles or is corrected", () => {
    const allTime = tournamentQueryKeys.workspacePredictionLeaderboard(7, 2).slice(0, 2);
    for (const resource of ["tournament.structure", "tournament.standings"] as const) {
      expect(resourceQueryKeys([resource], 42, { workspaceId: 7 })).toContainEqual(allTime);
    }
  });

  // A finished tournament's player stats stay fresh for an hour, and name each player's team and its final place.
  it("stales the player stats with whatever moves a team or its place", () => {
    for (const resource of [
      "tournament.detail",
      "tournament.standings",
      "tournament.structure",
      "tournament.teams"
    ] as const) {
      expect(resourceQueryKeys([resource], 42)).toContainEqual(tournamentQueryKeys.playerStats(42));
    }
  });

  // Every host click publishes the resource: these two are an all-time aggregate and a call to Discord.
  it("leaves the scoreboard and the voice list alone on a mix edit", () => {
    const stale = (key: readonly unknown[]) =>
      resourceQueryKeys(["workspace.pickup_mix"], 7).some((prefix) => prefix.every((part, index) => part === key[index]));

    expect(stale(customGameKeys.one(7, 12))).toBe(true);
    expect(stale(customGameKeys.stats(7, null, "overwatch"))).toBe(false);
    expect(stale(customGameKeys.voiceOptions(7, 12))).toBe(false);
  });

  it("de-duplicates keys shared by two resources in one event", () => {
    const keys = resourceQueryKeys(["tournament.detail", "tournament.structure"], 42);
    const serialized = keys.map((key) => JSON.stringify(key));

    expect(new Set(serialized).size).toBe(serialized.length);
  });

  it("ignores a resource it does not know instead of throwing", () => {
    expect(resourceQueryKeys(["nope" as RealtimeResource], 42)).toEqual([]);
  });
});
