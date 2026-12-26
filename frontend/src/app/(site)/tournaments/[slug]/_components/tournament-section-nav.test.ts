import { describe, expect, it } from "vitest";

import type { StreamEntry, StreamVod } from "@/types/stream.types";
import type { StageSummary, TournamentDisplayStatus } from "@/types/tournament.types";

import {
  buildTournamentSectionNav,
  getTournamentRailScrollState,
  hasStreamSection,
  isTournamentOverviewPath,
  observeTournamentRail,
  scrollTournamentRail,
  type TournamentRailElement
} from "./tournament-section-nav";

const tournamentId = "72";

function stage(overrides: Partial<StageSummary> = {}): StageSummary {
  return {
    id: 9,
    tournament_id: Number(tournamentId),
    name: "Playoffs",
    description: null,
    stage_type: "single_elimination",
    max_rounds: 3,
    order: 1,
    node_id: 1,
    status: "live",
    ranking_preset: null,
    tiebreak_order: null,
    scoring: {
      win: null,
      draw: null,
      loss: null,
      preset: null,
      columns: null,
      placement_points: null,
      formula: null
    },
    swiss_bye_points: null,
    swiss_qualify_wins: null,
    swiss_eliminate_losses: null,
    de_grand_final_type: "no_reset",
    seed_ranking: "slot",
    best_of: { default: 3, by_round: {}, final: null, swiss_qualify: null, swiss_eliminate: null },
    has_custom_bracket: false,
    challonge_id: null,
    challonge_slug: null,
    pairing_mode: null,
    playoff_team_count: null,
    ...overrides
  };
}

/** Before play no stage is live (`displayStatus` only says registration or check-in while none is). */
const PRE_PLAY: readonly TournamentDisplayStatus[] = ["announcement", "registration", "check_in"];

function model(
  status: TournamentDisplayStatus,
  pathname = `/tournaments/${tournamentId}/participants`,
  stages: StageSummary[] = [stage({ status: PRE_PLAY.includes(status) ? "draft" : "live" })]
) {
  return buildTournamentSectionNav({
    tournamentId,
    status,
    stages,
    hasTeams: true,
    hasMapPool: true,
    pathname
  });
}

describe("buildTournamentSectionNav", () => {
  it.each<TournamentDisplayStatus>(["announcement", "registration", "check_in"])(
    "keeps competition sections discoverable but locked during %s",
    (status) => {
      const items = model(status);
      const locked = items.filter((item) => !item.available);

      expect(locked.map((item) => item.id)).toEqual(["bracket", "matches", "stats"]);
      expect(items.find((item) => item.id === "overview")?.available).toBe(true);
      expect(items.find((item) => item.id === "participants")?.available).toBe(true);
      expect(locked.every((item) => Boolean(item.reasonKey))).toBe(true);
    }
  );

  it.each<TournamentDisplayStatus>(["live", "completed", "archived"])(
    "unlocks competition sections during %s when a stage exists",
    (status) => {
      expect(model(status).every((item) => item.available)).toBe(true);
    }
  );

  it("keeps competition locked while the tournament is live but no stage has started", () => {
    // Registration closed, teams forming: the phase reads `live`, play has not begun.
    const locked = model("live", undefined, [stage({ status: "draft" })]).filter((item) => !item.available);

    expect(locked.map((item) => item.id)).toEqual(["bracket", "matches", "stats"]);
  });

  it("orders the rail by phase: participants second before play, last after", () => {
    expect(model("registration").map((item) => item.id)).toEqual([
      "overview",
      "participants",
      "maps",
      "teams",
      "bracket",
      "matches",
      "stats"
    ]);
    expect(model("live").map((item) => item.id)).toEqual([
      "overview",
      "bracket",
      "teams",
      "matches",
      "maps",
      "stats",
      "participants"
    ]);
  });

  it("adds the player standings tab only for a tournament with an individual Swiss stage", () => {
    const ids = (status: TournamentDisplayStatus, stages: StageSummary[]) =>
      model(status, `/tournaments/${tournamentId}/participants`, stages).map((item) => item.id);
    const individual = stage({ stage_type: "individual_swiss", pairing_mode: "score" });

    expect(ids("live", [stage()])).not.toContain("ranking");
    expect(ids("live", [individual, stage()])).toEqual([
      "overview",
      "bracket",
      "ranking",
      "teams",
      "matches",
      "maps",
      "stats",
      "participants"
    ]);
    expect(
      model("registration", `/tournaments/${tournamentId}/ranking`, [{ ...individual, status: "draft" }]).find(
        (item) => item.id === "ranking"
      )
    ).toMatchObject({
      available: false,
      active: true,
      href: `/tournaments/${tournamentId}/ranking`,
      labelKey: "common.ranking"
    });
    expect(
      model("live", `/tournaments/${tournamentId}/ranking`, [individual]).find(
        (item) => item.id === "ranking"
      )
    ).toMatchObject({ available: true, active: true });
    // A finished table stays open before play.
    expect(
      model("registration", `/tournaments/${tournamentId}/ranking`, [
        stage({ stage_type: "individual_swiss", status: "completed" })
      ]).find((item) => item.id === "ranking")
    ).toMatchObject({ available: true });
  });

  it("shows Predictions only when there are any, and never locks them", () => {
    const section = (hasPredictions: boolean, status: TournamentDisplayStatus) =>
      buildTournamentSectionNav({
        tournamentId,
        status,
        stages: [stage({ status: status === "live" ? "live" : "draft" })],
        hasPredictions,
        pathname: `/tournaments/${tournamentId}/predictions`
      }).find((item) => item.id === "predictions");

    for (const status of ["registration", "live"] as const) {
      expect(section(false, status)).toBeUndefined();
      expect(section(true, status)).toMatchObject({
        available: true,
        active: true,
        href: `/tournaments/${tournamentId}/predictions`
      });
    }
  });

  it("locks only the bracket for missing stage structure once the tournament is over", () => {
    const items = model("completed", `/tournaments/${tournamentId}/bracket`, []);
    const bracket = items.find((item) => item.id === "bracket");

    expect(bracket).toMatchObject({
      available: false,
      active: true,
      reasonKey: "tournamentDetail.nav.reasons.noStages",
      href: `/tournaments/${tournamentId}/bracket`
    });
    expect(items.filter((item) => item.id !== "bracket").every((item) => item.available)).toBe(
      true
    );
  });

  it("unlocks Teams before play once rosters exist and locks it while there are none", () => {
    const teams = (hasTeams: boolean) =>
      buildTournamentSectionNav({
        tournamentId,
        status: "registration",
        stages: [stage({ status: "draft" })],
        hasTeams,
        pathname: `/tournaments/${tournamentId}/teams`
      }).find((item) => item.id === "teams");

    expect(teams(true)).toMatchObject({
      available: true,
      active: true,
      reasonKey: null,
      href: `/tournaments/${tournamentId}/teams`
    });
    expect(teams(false)).toMatchObject({
      available: false,
      reasonKey: "tournamentDetail.nav.reasons.noTeams"
    });
    // Once play starts without a roster, none is coming: the tab is gone, not locked.
    const liveIds = (hasTeams: boolean) =>
      buildTournamentSectionNav({
        tournamentId,
        status: "live",
        stages: [stage()],
        hasTeams,
        pathname: `/tournaments/${tournamentId}`
      }).map((item) => item.id);
    expect(liveIds(true)).toContain("teams");
    expect(liveIds(false)).not.toContain("teams");
  });

  it("links the bracket to the current stage, not to an unstarted playoff", () => {
    const stages = [
      stage({ id: 1, stage_type: "swiss", order: 0, status: "draft", is_published: false }),
      stage({ id: 2, stage_type: "double_elimination", order: 1, status: "draft", is_published: false })
    ];

    expect(model("live", undefined, stages).find((item) => item.id === "bracket")?.href).toBe(
      `/tournaments/${tournamentId}/bracket?stage=1`
    );
  });

  it("uses stable ids and label keys and never carries the folded sections", () => {
    const items = model("completed", `/tournaments/${tournamentId}/teams`);

    expect(items.map(({ id, labelKey }) => [id, labelKey])).toEqual([
      ["overview", "common.overview"],
      ["bracket", "common.bracket"],
      ["teams", "common.teams"],
      ["matches", "common.matches"],
      ["maps", "common.maps"],
      ["stats", "common.stats"],
      ["participants", "common.participants"]
    ]);
    // Schedule, Heroes and Standings folded into Overview / Stats / Bracket;
    // Draft moved to a header action. None may come back as a tab. Maps did
    // come back: a pool of map pictures is a section, not a statistic.
    const ids = items.map((item) => item.id) as string[];
    for (const gone of ["schedule", "heroes", "standings", "draft"]) {
      expect(ids).not.toContain(gone);
    }
  });

  it("puts Maps ahead of the bracket before the tournament starts", () => {
    const ids = model("registration", `/tournaments/${tournamentId}`).map((item) => item.id);

    expect(ids.indexOf("maps")).toBeLessThan(ids.indexOf("bracket"));
    // Reference data, never locked: the pool is published before play.
    expect(model("registration").find((item) => item.id === "maps")?.available).toBe(true);
  });

  it("shows Maps only when a map pool is configured", () => {
    // Absent, not locked — an empty Maps tab would promise a pool nobody
    // configured, in either phase order.
    for (const status of ["registration", "live"] as const) {
      const ids = buildTournamentSectionNav({
        tournamentId,
        status,
        stages: [stage()],
        hasTeams: true,
        pathname: `/tournaments/${tournamentId}`
      }).map((item) => item.id);

      expect(ids).not.toContain("maps");
    }
  });

  it("shows Stream only when there is something to watch", () => {
    const withStreams = buildTournamentSectionNav({
      tournamentId,
      status: "live",
      stages: [stage()],
      hasStreams: true,
      pathname: `/tournaments/${tournamentId}/stream`
    });
    expect(withStreams.find((item) => item.id === "stream")).toMatchObject({
      active: true,
      available: true,
      href: `/tournaments/${tournamentId}/stream`
    });
    expect(model("live").some((item) => item.id === "stream")).toBe(false);
  });

  it("puts Stream second while the tournament is live, and only then", () => {
    const ids = (status: TournamentDisplayStatus, hasStreams: boolean, stageStatus: StageSummary["status"] = "live") =>
      buildTournamentSectionNav({
        tournamentId,
        status,
        stages: [stage({ status: stageStatus })],
        hasTeams: true,
        hasRules: true,
        hasStreams,
        pathname: `/tournaments/${tournamentId}`
      }).map((item) => item.id);

    const played = ["rules", "bracket", "teams", "matches", "stats"];
    expect(ids("live", true)).toEqual(["overview", "stream", ...played, "participants"]);
    expect(ids("live", false)).toEqual(["overview", ...played, "participants"]);
    expect(ids("completed", true, "completed")).toEqual(["overview", ...played, "stream", "participants"]);
    expect(ids("completed", false, "completed")).toEqual(["overview", ...played, "participants"]);

    const signUp = ["overview", "rules", "participants", "teams", "bracket", "matches", "stats"];
    expect(ids("registration", true, "draft")).toEqual(signUp);
    expect(ids("registration", false, "draft")).toEqual(signUp);
    // Live in the store with no stage started yet: the tab still stands where it will stay.
    expect(ids("live", true, "draft").slice(0, 3)).toEqual(["overview", "stream", "rules"]);
  });

  // After the event the shell no longer makes the live read at all, so a past
  // broadcast is the one thing that keeps the tab on a finished tournament.
  it("counts an official link, a live participant or a past broadcast as something to watch", () => {
    const entry = {} as StreamEntry;
    const vod = {} as StreamVod;

    expect(hasStreamSection(undefined, undefined)).toBe(false);
    expect(hasStreamSection({ official: [], participants: [], cast: null }, { vods: [] })).toBe(false);
    expect(hasStreamSection({ official: [entry], participants: [], cast: null }, undefined)).toBe(true);
    expect(hasStreamSection({ official: [], participants: [entry], cast: null }, { vods: [] })).toBe(true);
    expect(hasStreamSection(undefined, { vods: [vod] })).toBe(true);
  });

  it("shows Rules only when the organizer published a document", () => {
    const withRules = buildTournamentSectionNav({
      tournamentId,
      status: "registration",
      stages: [stage()],
      hasRules: true,
      pathname: `/tournaments/${tournamentId}/rules`
    });
    expect(withRules.find((item) => item.id === "rules")).toMatchObject({
      active: true,
      // Never gated: the regulations are what a player reads before signing up.
      available: true,
      labelKey: "common.rules",
      href: `/tournaments/${tournamentId}/rules`
    });
    // Absent, not locked — an empty Rules tab would promise a document nobody
    // wrote, in either phase order.
    expect(model("registration").some((item) => item.id === "rules")).toBe(false);
    expect(model("live").some((item) => item.id === "rules")).toBe(false);
  });

  it("shows the Table only for a tournament with a leaderboard, right after Rules during play", () => {
    const ids = (input: { status: TournamentDisplayStatus; hasLeaderboard?: boolean }) =>
      buildTournamentSectionNav({
        tournamentId,
        stages: [stage()],
        hasRules: true,
        pathname: `/tournaments/${tournamentId}`,
        ...input
      }).map((item) => item.id);

    expect(ids({ status: "live" })).not.toContain("table");
    expect(ids({ status: "live", hasLeaderboard: true }).slice(0, 3)).toEqual(["overview", "rules", "table"]);
  });

  it("keeps Rules directly under Overview in both phase orders", () => {
    // The one section whose place does not move with the phase: before play it
    // decides whether a player signs up, during play it settles a dispute.
    for (const status of ["registration", "live"] as const) {
      const ids = buildTournamentSectionNav({
        tournamentId,
        status,
        stages: [stage()],
        hasRules: true,
        pathname: `/tournaments/${tournamentId}`
      }).map((item) => item.id);

      expect(ids.slice(0, 2)).toEqual(["overview", "rules"]);
    }
  });

  it("links Overview to the tournament root and marks exactly the canonical route active", () => {
    const root = model("live", `/tournaments/${tournamentId}/`);
    expect(root.filter((item) => item.active).map((item) => item.id)).toEqual(["overview"]);
    expect(root.find((item) => item.id === "overview")?.href).toBe(`/tournaments/${tournamentId}`);

    const nested = model("live", `/tournaments/${tournamentId}/matches/`);
    expect(nested.filter((item) => item.active).map((item) => item.id)).toEqual(["matches"]);
  });
});

describe("a link by numeric id or retired slug", () => {
  it("marks the same section as the current slug does", () => {
    const active = (pathname: string) =>
      buildTournamentSectionNav({
        tournamentId: "anak-cup",
        status: "live",
        stages: [stage()],
        hasTeams: true,
        hasPredictions: true,
        pathname
      })
        .filter((item) => item.active)
        .map((item) => item.id);

    expect(active("/tournaments/72/predictions")).toEqual(["predictions"]);
    expect(active("/tournaments/old-cup/participants")).toEqual(["participants"]);
    expect(active("/tournaments/72/bracket?stage=9")).toEqual(["bracket"]);
    expect(active("/tournaments/72")).toEqual(["overview"]);
    expect(active("/tournaments/72/pregame/5")).toEqual([]);
  });
});

describe("isTournamentOverviewPath", () => {
  it("agrees with the rail about which section is open", () => {
    for (const pathname of [
      `/tournaments/${tournamentId}`,
      `/tournaments/${tournamentId}/`,
      `/tournaments/${tournamentId}?from=list`,
      `/tournaments/${tournamentId}/matches`,
      `/tournaments/${tournamentId}/bracket`
    ]) {
      const overviewIsActive =
        model("live", pathname).find((item) => item.id === "overview")?.active === true;
      expect(isTournamentOverviewPath(pathname)).toBe(overviewIsActive);
    }

    expect(isTournamentOverviewPath(`/tournaments/${tournamentId}`)).toBe(true);
    expect(isTournamentOverviewPath(`/tournaments/${tournamentId}/?ref=1`)).toBe(true);
    expect(isTournamentOverviewPath(`/tournaments/${tournamentId}/stats`)).toBe(false);
    expect(isTournamentOverviewPath("/tournaments")).toBe(false);
  });
});

class FakeRail implements TournamentRailElement {
  scrollWidth = 100;
  clientWidth = 100;
  scrollLeft = 0;
  private scrollListeners = new Set<() => void>();

  addEventListener(_type: "scroll", listener: () => void) {
    this.scrollListeners.add(listener);
  }

  removeEventListener(_type: "scroll", listener: () => void) {
    this.scrollListeners.delete(listener);
  }

  scrollBy(options: ScrollToOptions) {
    const maxScrollLeft = Math.max(0, this.scrollWidth - this.clientWidth);
    this.scrollLeft = Math.min(maxScrollLeft, Math.max(0, this.scrollLeft + (options.left ?? 0)));
    this.emitScroll();
  }

  emitScroll() {
    this.scrollListeners.forEach((listener) => listener());
  }

  get listenerCount() {
    return this.scrollListeners.size;
  }
}

function createFrameScheduler() {
  let nextId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  const cancelled: number[] = [];

  return {
    requestAnimationFrame(callback: FrameRequestCallback) {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id: number) {
      cancelled.push(id);
      frames.delete(id);
    },
    flush() {
      const pending = [...frames.entries()];
      frames.clear();
      pending.forEach(([, callback]) => callback(0));
    },
    cancelled
  };
}

describe("tournament rail overflow behavior", () => {
  it("derives no-overflow, left-edge, middle, and right-edge controls with tolerance", () => {
    expect(
      getTournamentRailScrollState({ scrollWidth: 100, clientWidth: 100, scrollLeft: 0 })
    ).toEqual({ hasOverflow: false, canScrollPrevious: false, canScrollNext: false });
    expect(
      getTournamentRailScrollState({ scrollWidth: 300, clientWidth: 100, scrollLeft: 1 })
    ).toEqual({ hasOverflow: true, canScrollPrevious: false, canScrollNext: true });
    expect(
      getTournamentRailScrollState({ scrollWidth: 300, clientWidth: 100, scrollLeft: 80 })
    ).toEqual({ hasOverflow: true, canScrollPrevious: true, canScrollNext: true });
    expect(
      getTournamentRailScrollState({ scrollWidth: 300, clientWidth: 100, scrollLeft: 199 })
    ).toEqual({ hasOverflow: true, canScrollPrevious: true, canScrollNext: false });
  });

  it("updates edge controls after explicit next/previous scrolling", () => {
    const rail = new FakeRail();
    rail.scrollWidth = 300;
    const scheduler = createFrameScheduler();
    const states: ReturnType<typeof getTournamentRailScrollState>[] = [];
    const observer = observeTournamentRail(rail, (state) => states.push(state), {
      createResizeObserver: null,
      windowTarget: { addEventListener() {}, removeEventListener() {} },
      ...scheduler
    });
    scheduler.flush();

    scrollTournamentRail(rail, 1, "auto");
    scheduler.flush();
    expect(states.at(-1)).toEqual({
      hasOverflow: true,
      canScrollPrevious: true,
      canScrollNext: true
    });

    scrollTournamentRail(rail, 1, "auto");
    scheduler.flush();
    expect(states.at(-1)).toEqual({
      hasOverflow: true,
      canScrollPrevious: true,
      canScrollNext: false
    });

    scrollTournamentRail(rail, -1, "auto");
    scheduler.flush();
    expect(states.at(-1)?.canScrollNext).toBe(true);
    observer.cleanup();
  });

  it("remeasures through ResizeObserver and disconnects listeners and queued frames", () => {
    const rail = new FakeRail();
    const scheduler = createFrameScheduler();
    const states: ReturnType<typeof getTournamentRailScrollState>[] = [];
    let resizeCallback: (() => void) | undefined;
    let disconnected = false;

    const observer = observeTournamentRail(rail, (state) => states.push(state), {
      createResizeObserver(callback) {
        resizeCallback = callback;
        return {
          observe() {},
          disconnect() {
            disconnected = true;
          }
        };
      },
      ...scheduler
    });
    scheduler.flush();
    expect(states.at(-1)?.hasOverflow).toBe(false);
    expect(rail.listenerCount).toBe(1);

    rail.scrollWidth = 260;
    resizeCallback?.();
    scheduler.flush();
    expect(states.at(-1)?.hasOverflow).toBe(true);

    rail.emitScroll();
    observer.cleanup();
    expect(disconnected).toBe(true);
    expect(rail.listenerCount).toBe(0);
    expect(scheduler.cancelled).toHaveLength(1);
  });

  it("uses and removes a window resize fallback when ResizeObserver is unavailable", () => {
    const rail = new FakeRail();
    const scheduler = createFrameScheduler();
    const states: ReturnType<typeof getTournamentRailScrollState>[] = [];
    let resizeListener: (() => void) | undefined;
    let removed = false;
    const observer = observeTournamentRail(rail, (state) => states.push(state), {
      createResizeObserver: null,
      windowTarget: {
        addEventListener(_type, listener) {
          resizeListener = listener;
        },
        removeEventListener(_type, listener) {
          removed = listener === resizeListener;
        }
      },
      ...scheduler
    });
    scheduler.flush();

    rail.scrollWidth = 220;
    resizeListener?.();
    scheduler.flush();
    expect(states.at(-1)?.hasOverflow).toBe(true);
    observer.cleanup();

    expect(removed).toBe(true);
  });

  it("does not let reserved control columns create borderline overflow hysteresis", () => {
    const rail = new FakeRail();
    const container = { clientWidth: 520 };
    const contentWidth = 500;
    const scheduler = createFrameScheduler();
    const states: ReturnType<typeof getTournamentRailScrollState>[] = [];
    let resizeCallback: (() => void) | undefined;
    const applyLayout = (withControls: boolean) => {
      rail.clientWidth = container.clientWidth - (withControls ? 64 : 0);
      rail.scrollWidth = Math.max(contentWidth, rail.clientWidth);
    };

    applyLayout(false);
    const observer = observeTournamentRail(rail, (state) => states.push(state), {
      measurementContainer: container,
      createResizeObserver(callback) {
        resizeCallback = callback;
        return { observe() {}, disconnect() {} };
      },
      ...scheduler
    });
    scheduler.flush();
    expect(states.at(-1)?.hasOverflow).toBe(false);

    container.clientWidth = 450;
    applyLayout(false);
    resizeCallback?.();
    scheduler.flush();
    expect(states.at(-1)?.hasOverflow).toBe(true);

    applyLayout(true);
    resizeCallback?.();
    scheduler.flush();
    expect(states.at(-1)?.hasOverflow).toBe(true);

    container.clientWidth = 520;
    applyLayout(true);
    resizeCallback?.();
    scheduler.flush();
    expect(states.at(-1)?.hasOverflow).toBe(false);

    applyLayout(false);
    resizeCallback?.();
    scheduler.flush();
    expect(states.at(-1)?.hasOverflow).toBe(false);
    observer.cleanup();
  });
});
