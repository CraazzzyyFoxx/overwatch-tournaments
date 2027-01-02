import { describe, expect, it } from "vitest";

import type { Encounter } from "@/types/encounter.types";
import type { Tournament } from "@/types/tournament.types";

import { collectStages, stageKey } from "./tournamentMatches.model";

describe("matches without a stage", () => {
  it("share one bucket, whether the read says null or, as the encounter list does, leaves the field out", () => {
    const encounters = [{ id: 1 }, { id: 2, stage_id: null }] as Encounter[];
    const stages = collectStages(encounters, { stages: [] as Tournament["stages"] } as Tournament);

    expect(stages.map((stage) => stage.id)).toEqual([null]);
    expect(encounters.map((encounter) => stageKey(encounter.stage_id))).toEqual(["none", "none"]);
  });
});
