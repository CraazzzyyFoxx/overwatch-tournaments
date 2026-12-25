// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
import type { CastSource } from "@/hooks/cast/useCastData";
import { mount, press, unmount } from "./__fixtures__/dom";

const encounters = vi.hoisted(() => ({ getAll: vi.fn(), getEncounter: vi.fn() }));
vi.mock("@/services/encounter.service", () => ({ default: encounters }));
vi.mock("@/hooks/cast/useCastState", () => ({
  useCastState: () => ({ data: { encounter_id: null, tournament_id: null } })
}));
// The scene's own reader, reduced to the one read this is about: it says nothing of a failure.
vi.mock("@/hooks/cast/useCastData", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  const { encounterQueryKeys } = await import("@/lib/encounters/query-keys");
  /** Match 5 is behind, `id` was won by the first of the teams 1 and 2. */
  const bracket = (id: number | null, air: object, teams: object) => ({
    air,
    teams,
    layout: {
      nodes: [5, id ?? 90].map((nodeId) => ({
        encounter: {
          id: nodeId,
          result_status: "confirmed",
          teams: [
            { team_id: 1, name: "One", team: { name: "One" } },
            { team_id: 2, name: "Two", team: null }
          ]
        },
        data: {
          winner: 1,
          isCompleted: true,
          seats: {
            one: { teamId: 1, name: "One", score: 2 },
            two: { teamId: 2, name: "Two", score: 1 }
          }
        }
      })),
      edges: [{ sourceId: id, teamId: 1, isCompleted: true }]
    },
    groups: [{ id: 1, rows: [3, 2].map((teamId) => ({ teamId, name: `Row ${teamId}` })) }]
  });
  const teams = { a: { name: "One" }, b: { name: "Two" } };
  const sample = {
    match: { encounterId: 0, upNext: false, teams },
    bracket: bracket(0, { encounterId: 0, nextEncounterId: null }, { a: 1, b: 2 })
  };
  return {
    useSampleCastData: () => ({ data: sample }),
    useCastData: ({ encounterId, nextEncounterId, tournamentId, upNext }: CastSource) => {
      const match = useQuery({
        queryKey: encounterQueryKeys.detail(encounterId),
        queryFn: () => encounters.getEncounter(encounterId),
        enabled: encounterId !== null
      }).data;
      const air = upNext
        ? { encounterId: null, nextEncounterId: encounterId }
        : { encounterId, nextEncounterId };
      const sides = encounterId === null ? { a: null, b: null } : { a: 1, b: 2 };
      return {
        data:
          encounterId === null || match
            ? {
                tournament: { id: tournamentId },
                match: match ? { ...match, teams, upNext } : null,
                bracket: bracket(encounterId, air, sides)
              }
            : null
      };
    }
  };
});

import type { PreviewPhase } from "./preview-data";
import { SAMPLE, usePreview } from "./usePreview";

function Probe({
  phase = "onAir",
  longNames = false
}: Readonly<{ phase?: PreviewPhase; longNames?: boolean }>) {
  const { data, failed, lacking, retry, pick } = usePreview(3, undefined, longNames, phase);
  const { match, bracket, tournament } = data ?? {};
  const seats = bracket?.layout?.nodes.map((node) => node.data.seats) ?? [];
  return (
    <>
      <p>{`match ${match?.encounterId}, ${failed ? "failed" : "fine"}`}</p>
      <p>{`up next ${match?.upNext}, tournament ${tournament?.id}, teams ${bracket?.teams.a}`}</p>
      <p>{`marked ${bracket?.air.encounterId}/${bracket?.air.nextEncounterId}`}</p>
      <p>{seats.map(({ one, two }) => `${one.score}:${two.score}`).join(", ")}</p>
      <p>{`won ${bracket?.layout?.nodes.map(({ data: node }) => node.isCompleted && node.winner)}`}</p>
      <p>{`way ${bracket?.layout?.edges.map((edge) => edge.teamId)}`}</p>
      <p>{`seats ${seats.map(({ one, two }) => `${one.name}/${two.name}`)}`}</p>
      <p>{`rows ${bracket?.groups[0].rows.map((row) => row.name)}`}</p>
      <p>{`cards ${bracket?.layout?.nodes.map(({ encounter }) => encounter.teams.map((seat) => (seat.team ?? seat).name).join("/"))}`}</p>
      <p>{`${lacking ? "lacks" : "has"} it`}</p>
      <button onClick={retry}>Again</button>
      <button onClick={() => pick(SAMPLE)}>Example</button>
    </>
  );
}

beforeEach(() => {
  const team = (name: string) => ({ name });
  encounters.getAll.mockResolvedValue({
    results: [
      {
        id: 90,
        slot_count: 2,
        tournament_id: 14,
        status: "completed",
        teams: [team("A"), team("B")]
      }
    ]
  });
});
afterEach(unmount);

it("tells when the example stands in for a match that could not be read, and reads it again", async () => {
  encounters.getEncounter.mockRejectedValueOnce(
    new ApiError(404, [{ msg: "x", code: "not_found" }])
  );
  await mount(<Probe />);
  expect(document.body.textContent).toContain("match 0, failed");

  encounters.getEncounter.mockResolvedValue({ encounterId: 90 });
  await press("Again");
  expect(document.body.textContent).toContain("match 90, fine");
});

it("shows a real match as the next one, and its tournament without a match", async () => {
  encounters.getEncounter.mockResolvedValue({ encounterId: 90 });
  await mount(<Probe phase="next" />);
  expect(document.body.textContent).toContain("match 90, fineup next true");
  await unmount();
  await mount(<Probe phase="none" />);
  expect(document.body.textContent).toContain(
    "match undefined, fineup next undefined, tournament 14"
  );
});

it("draws the example, and says so, where the match has nothing of the kind", async () => {
  encounters.getEncounter.mockResolvedValue({ encounterId: 90 });
  await mount(<Probe phase="series" />);
  expect(document.body.textContent).toContain("match 0, fine");
  expect(document.body.textContent).toContain("lacks it");
  await press("Example");
  expect(document.body.textContent).toContain("has it");
});

it("takes the example through the same states, its match without a score until it is on air", async () => {
  await mount(<Probe />);
  await press("Example");
  expect(document.body.textContent).toContain("2:1, 2:1");
  await unmount();
  await mount(<Probe phase="next" />);
  await press("Example");
  expect(document.body.textContent).toContain(
    "match 0, fineup next true, tournament undefined, teams 1"
  );
  expect(document.body.textContent).toContain("2:1, 0:0");
  await unmount();
  await mount(<Probe phase="none" />);
  await press("Example");
  expect(document.body.textContent).toContain(
    "match undefined, fineup next undefined, tournament undefined, teams null"
  );
});

it("shows a match played long ago as not played while it is the next one", async () => {
  encounters.getEncounter.mockResolvedValue({ encounterId: 90 });
  await mount(<Probe />);
  expect(document.body.textContent).toContain("2:1, 2:1won 1,1way 1");
  await unmount();
  await mount(<Probe phase="next" />);
  expect(document.body.textContent).toContain("marked null/90");
  expect(document.body.textContent).toContain("2:1, 0:0won 1,falseway seats");
});

it("marks no match at all without one", async () => {
  await mount(<Probe phase="none" />);
  expect(document.body.textContent).toContain("marked null/null");
  // Nothing is made up about the tournament: what was played stays played.
  expect(document.body.textContent).toContain("2:1, 2:1");
});

it("makes the names long in the bracket and the table too, and short again", async () => {
  const longA = messages.cast.editor.preview.longA;
  const longB = messages.cast.editor.preview.longB;
  encounters.getEncounter.mockResolvedValue({ encounterId: 90 });
  await mount(<Probe longNames />);
  expect(document.body.textContent).toContain(`seats ${longA}/${longB},${longA}/${longB}`);
  expect(document.body.textContent).toContain(`cards ${longA}/${longB},${longA}/${longB}`);
  expect(document.body.textContent).toContain(`rows Row 3,${longB}`);
  await press("Example");
  expect(document.body.textContent).toContain(`seats ${longA}/${longB}`);
  await unmount();
  await mount(<Probe longNames phase="none" />);
  expect(document.body.textContent).toContain(`seats ${longA}/${longB}`);
  await unmount();
  // The example is one object for the whole life of the page.
  await mount(<Probe />);
  await press("Example");
  expect(document.body.textContent).toContain("seats One/Two,One/Two");
  expect(document.body.textContent).toContain("cards One/Two,One/Two");
  expect(document.body.textContent).toContain("rows Row 3,Row 2");
});
