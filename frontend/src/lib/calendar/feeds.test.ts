import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/error";

import { calendarResponse, playerCalendar, tournamentCalendar } from "./feeds";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/fetch", () => ({ apiFetch }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const messages = (await import("@/i18n/messages/en.json")).default;
  return { getTranslations: async () => createTranslator({ locale: "en", messages }) };
});

const ORIGIN = "https://club.owt.test";
/** Path to its answer; a path that is not here is a 404, like a hidden tournament. */
let answers: Record<string, unknown> = {};

const tournament = (id: number, patch: Record<string, unknown> = {}) => ({
  id,
  slug: `cup-${id}`,
  name: `Cup ${id}`,
  workspace_id: 3,
  status: "live",
  start_date: "2026-12-30T00:00:00Z",
  end_date: "2026-12-31T00:00:00Z",
  stages: [],
  ...patch
});
const encounter = (id: number, scheduled_at: string | null, patch: Record<string, unknown> = {}) => ({
  id,
  scoring_preset: "wins",
  round: -2,
  best_of: 3,
  scheduled_at,
  ended_at: null,
  stage: { name: "Playoffs" },
  teams: [
    { slot: 2, name: "Beta" },
    { slot: 1, name: "Alpha" }
  ],
  ...patch
});
const page = (results: unknown[]) => ({ results, total: results.length });
const lines = (ics: string) => ics.replaceAll("\r\n ", "").split("\r\n");
const valuesOf = (ics: string, name: string) =>
  lines(ics)
    .filter((line) => line.startsWith(name))
    .map((line) => line.slice(line.indexOf(":") + 1));

beforeEach(() => {
  answers = {};
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-24T12:00:00Z"));
  apiFetch.mockReset().mockImplementation(async (path: string, options: { query?: { tournament_id?: number } }) => {
    const tournamentId = options.query?.tournament_id;
    const answer = answers[tournamentId ? `${path}?${tournamentId}` : path];
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new ApiError(404, [{ msg: "Not found", code: "not_found" }]);
    return Response.json(answer);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("tournament feed", () => {
  it("lists every timed match and keeps a moved match's UID", async () => {
    answers["/api/v1/tournaments/cup-1"] = tournament(1);
    answers["/api/v1/encounters?1"] = page([encounter(7, "2026-12-30T18:00:00+03:00"), encounter(8, null)]);
    const before = await tournamentCalendar("cup-1", ORIGIN);

    expect(valuesOf(before, "SUMMARY")).toEqual(["Alpha — Beta"]);
    expect(valuesOf(before, "DTSTART")).toEqual(["20261230T150000Z"]);
    // A Bo3 without a recorded end: three maps of half an hour.
    expect(valuesOf(before, "DTEND")).toEqual(["20261230T163000Z"]);
    expect(valuesOf(before, "URL")).toEqual([`${ORIGIN}/encounters/7`]);
    expect(valuesOf(before, "DESCRIPTION")[0]).toContain("Cup 1\\nPlayoffs · LB Round 2 · Bo3");

    answers["/api/v1/encounters?1"] = page([encounter(7, "2026-12-31T18:00:00Z")]);
    const after = await tournamentCalendar("cup-1", "https://owt.test");

    expect(valuesOf(after, "DTSTART")).toEqual(["20261231T180000Z"]);
    expect(valuesOf(after, "UID")).toEqual(valuesOf(before, "UID"));
  });

  it("takes the tournament's UTC days whatever the server's zone, and has nothing without dates", async () => {
    answers["/api/v1/encounters?1"] = page([encounter(8, null)]);
    for (const zone of ["Pacific/Honolulu", "Asia/Tokyo"]) {
      vi.stubEnv("TZ", zone);
      answers["/api/v1/tournaments/cup-1"] = tournament(1);
      const ics = await tournamentCalendar("cup-1", ORIGIN);
      expect(valuesOf(ics, "DTSTART")).toEqual(["20261230"]);
      expect(valuesOf(ics, "DTEND")).toEqual(["20270101"]);
    }

    answers["/api/v1/tournaments/cup-1"] = tournament(1, { start_date: null, end_date: null });
    const empty = await tournamentCalendar("cup-1", ORIGIN);
    expect(empty).toContain("BEGIN:VCALENDAR");
    expect(empty).not.toContain("BEGIN:VEVENT");
  });

  it("includes the lobbies the encounter list leaves out", async () => {
    answers["/api/v1/tournaments/cup-1"] = tournament(1, {
      stages: [{ id: 4, name: "League", stage_type: "ffa_league" }]
    });
    answers["/api/v1/encounters?1"] = page([]);
    answers["/api/v1/tournaments/1/stages/4/ffa"] = [
      { encounter_id: 9, stage_id: 4, name: "Lobby A", best_of: 2, scheduled_at: "2026-12-30T18:00:00Z" }
    ];
    const ics = await tournamentCalendar("cup-1", ORIGIN);

    expect(valuesOf(ics, "SUMMARY")).toEqual(["Lobby A"]);
    expect(valuesOf(ics, "DTEND")).toEqual(["20261230T190000Z"]);
  });
});

describe("feed response", () => {
  it("is a 404 for a hidden tournament, asked for without the visitor's session", async () => {
    const response = await calendarResponse(tournamentCalendar("secret", ORIGIN));

    expect(response.status).toBe(404);
    for (const [, options] of apiFetch.mock.calls)
      expect(options).toMatchObject({ skipAuth: true, skipRefreshRetry: true });
  });

  it("fails instead of serving a feed with missing events", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    answers["/api/v1/tournaments/cup-1"] = tournament(1);
    answers["/api/v1/encounters?1"] = new Error("timeout");

    expect((await calendarResponse(tournamentCalendar("cup-1", ORIGIN))).status).toBe(503);
    log.mockRestore();
  });

  it("is a calendar with a short cache", async () => {
    const response = await calendarResponse(Promise.resolve("BEGIN:VCALENDAR"));

    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
  });
});

describe("player feed", () => {
  it("has the player's own timed matches and the days of coming tournaments they are approved in", async () => {
    const open = (id: number, patch = {}) =>
      tournament(id, { flow_nodes: [{ id: id * 10, kind: "registration", status: "open" }], ...patch });
    const list = (status: string) => ({ registrations: [{ user_id: 5, status }] });
    answers["/api/v1/users/Ann-1234"] = { id: 5, name: "Ann#1234" };
    // Tournament 2 is hidden from the public: the player's own match list still names it.
    answers["/api/v1/users/5/encounters"] = page([
      { id: 7, tournament_id: 1 },
      { id: 20, tournament_id: 2 }
    ]);
    answers["/api/v1/tournaments"] = page([
      open(1),
      open(3),
      open(4),
      open(5, { start_date: "2026-12-01T00:00:00Z", end_date: "2026-12-02T00:00:00Z" })
    ]);
    answers["/api/v1/tournaments/1"] = tournament(1);
    answers["/api/v1/encounters?1"] = page([
      encounter(7, "2026-12-30T18:00:00Z"),
      encounter(8, "2026-12-30T20:00:00Z")
    ]);
    answers["/api/v1/tournaments/3/registration/list"] = list("approved");
    answers["/api/v1/tournaments/4/registration/list"] = list("pending");
    answers["/api/v1/tournaments/5/registration/list"] = list("approved");

    const ics = await playerCalendar("Ann-1234", ORIGIN, null);

    expect(valuesOf(ics, "UID").map((uid) => uid.split("@")[0])).toEqual(["encounter-7", "tournament-3"]);
    expect(valuesOf(ics, "X-WR-CALNAME")[0]).toMatch(/^Ann · /);
  });

  it("keeps a coming match that was made long before the player's latest hundred", async () => {
    answers["/api/v1/users/Ann-1234"] = { id: 5, name: "Ann#1234" };
    const history = [
      ...Array.from({ length: 150 }, (_, index) => ({ id: 1000 + index, tournament_id: 100 + index })),
      { id: 7, tournament_id: 1 }
    ];
    answers["/api/v1/tournaments"] = page([tournament(1)]);
    answers["/api/v1/tournaments/1"] = tournament(1);
    answers["/api/v1/encounters?1"] = page([encounter(7, "2026-12-30T18:00:00Z")]);
    const serve = apiFetch.getMockImplementation()!;
    apiFetch.mockImplementation(async (path: string, options: { query: { per_page: number } }) => {
      if (path !== "/api/v1/users/5/encounters") return serve(path, options);
      const { per_page } = options.query;
      return Response.json(page(per_page === -1 ? history : history.slice(0, per_page)));
    });

    const ics = await playerCalendar("Ann-1234", ORIGIN, null);

    expect(valuesOf(ics, "UID").map((uid) => uid.split("@")[0])).toEqual(["encounter-7"]);
    expect(valuesOf(ics, "DTSTART")).toEqual(["20261230T180000Z"]);
  });

  it("reads a few participants lists at a time, a limited number of them, and none after a failure", async () => {
    answers["/api/v1/users/Ann-1234"] = { id: 5, name: "Ann#1234" };
    answers["/api/v1/users/5/encounters"] = page([]);
    answers["/api/v1/tournaments"] = page(
      Array.from({ length: 80 }, (_, index) =>
        tournament(index + 1, { flow_nodes: [{ id: index + 1, kind: "registration", status: "open" }] })
      )
    );
    const serve = apiFetch.getMockImplementation()!;
    let lists = 0;
    let active = 0;
    let peak = 0;
    let failing = false;
    apiFetch.mockImplementation(async (path: string, options: unknown) => {
      if (!path.endsWith("/registration/list")) return serve(path, options);
      lists += 1;
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      if (failing) throw new Error("timeout");
      return Response.json({ registrations: [] });
    });

    await playerCalendar("Ann-1234", ORIGIN, null);
    expect(peak).toBeLessThanOrEqual(5);
    expect(lists).toBe(30);

    lists = 0;
    failing = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await calendarResponse(playerCalendar("Ann-1234", ORIGIN, null))).status).toBe(503);
    expect(lists).toBeLessThanOrEqual(5);
    log.mockRestore();
  });
});
