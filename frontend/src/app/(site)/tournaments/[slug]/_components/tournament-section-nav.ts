import { hasPlayStarted, pickCurrentStage } from "@/lib/tournament/stages";
import type { StreamVods, TournamentStreams } from "@/types/stream.types";
import type { StageSummary, TournamentDisplayStatus } from "@/types/tournament.types";

export type TournamentSectionId =
  | "overview" | "rules" | "bracket" | "ranking" | "table" | "teams" | "matches" | "maps" | "stats" | "predictions" | "stream" | "participants";

type TournamentNavReasonKey =
  | "tournamentDetail.nav.reasons.competitionNotStarted"
  | "tournamentDetail.nav.reasons.noStages"
  | "tournamentDetail.nav.reasons.noTeams";

/** Every section labels itself from `common.<id>`. */
type TournamentSectionLabelKey = `common.${TournamentSectionId}`;

export type TournamentSectionNavItem = {
  id: TournamentSectionId;
  labelKey: TournamentSectionLabelKey;
  href: string;
  active: boolean;
  available: boolean;
  reasonKey: TournamentNavReasonKey | null;
};

type BuildTournamentSectionNavInput = {
  tournamentId: string;
  status: TournamentDisplayStatus;
  stages: StageSummary[];
  /**
   * Whether any team exists yet. Teams are formed before play starts (balancer
   * run or draft), so the section opens as soon as there is a roster to show
   * rather than waiting for the competition phase. Once play starts without
   * one (an individual tournament), none is coming: the section disappears.
   */
  hasTeams?: boolean;
  /**
   * Whether the tournament has anything to watch (`hasStreamSection`). Unlike
   * Teams, the Stream section does not lock when it is empty: it disappears. A
   * lock advertises content the organizer has not published YET, and every
   * tournament would carry that promise forever, because most of them never
   * have a stream.
   */
  hasStreams?: boolean;
  /**
   * Whether the organizer published a rules document. Absent-or-present like
   * Stream and for the same reason: an empty Rules tab would promise a
   * regulation nobody wrote, and most tournaments publish none.
   */
  hasRules?: boolean;
  /**
   * Whether any map veto config names a map. Absent-or-present like Rules: an
   * empty Maps tab would promise a pool nobody configured.
   */
  hasMapPool?: boolean;
  /**
   * Whether the flow has a leaderboard node. Absent-or-present like Rules, and
   * never locked: the table shows tentative rows as soon as results exist.
   */
  hasLeaderboard?: boolean;
  /** Whether predictions are open or somebody made one. Absent-or-present like Rules. */
  hasPredictions?: boolean;
  pathname: string;
};

const competitionOnlySections = new Set<TournamentSectionId>(["bracket", "matches", "stats"]);

/**
 * The rail's order is a function of the phase, not a constant. Before play the
 * viewer's job is to register and see who else did, so Participants sits second;
 * once play starts the registration list is history and moves to the end, behind
 * everything that describes the competition itself. While the tournament is live,
 * Stream goes second whichever order applies (`buildTournamentSectionNav`).
 */
const preCompetitionOrder: TournamentSectionId[] = [
  "overview",
  // The regulations lead both orders, behind the overview (and the streams of a
  // live tournament), and do not move with the phase: before play they
  // are what a player reads to decide whether to sign up, during play they are
  // what a dispute is settled by. Neither is a thing to hunt for at the far end
  // of the rail.
  "rules",
  "participants",
  // Which maps the tournament plays is reference data a registering player
  // reads before anything about the bracket, so it sits ahead of it.
  "maps",
  "teams",
  "bracket",
  "ranking",
  "table",
  "matches",
  "stats",
  "predictions"
];

const competitionOrder: TournamentSectionId[] = [
  "overview",
  "rules",
  "table",
  "bracket",
  "ranking",
  "teams",
  "matches",
  "maps",
  "stats",
  "predictions",
  "stream",
  "participants"
];

function normalizePathname(pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0] || "/";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * The part of a tournament route after its ref: `""` on the overview, `/stats` on Statistics, `null` off a
 * tournament. The ref itself is never compared: a notification links by numeric id and an old link by a retired
 * slug, and both open the same shell without a redirect.
 */
function sectionPath(pathname: string): string | null {
  const match = /^\/tournaments\/[^/]+(.*)$/.exec(normalizePathname(pathname));
  return match ? match[1] : null;
}

/**
 * Whether `pathname` is a tournament's overview route: the same comparison `buildTournamentSectionNav` makes for
 * the overview item, so the shell's header and the rail's `aria-current` cannot disagree.
 */
export function isTournamentOverviewPath(pathname: string): boolean {
  return sectionPath(pathname) === "";
}

function resolveBracketHref(
  tournamentId: string,
  status: TournamentDisplayStatus,
  stages: StageSummary[]
): string {
  const primary = pickCurrentStage(stages, status);

  return primary
    ? `/tournaments/${tournamentId}/bracket?stage=${primary.id}`
    : `/tournaments/${tournamentId}/bracket`;
}

/**
 * Why a section is locked, or `null` when nothing locks it. Order is the
 * precedence the rail explains: the phase gate is the broadest reason, so it
 * speaks first, and the per-section gates only get a say once the phase allows
 * the section at all. `available` is the absence of any reason, so the tooltip
 * and the lock can never disagree.
 */
function resolveNavLockReason(
  locks: Readonly<{
    phaseLocked: boolean;
    stageLocked: boolean;
    teamsLocked: boolean;
  }>
): TournamentNavReasonKey | null {
  if (locks.phaseLocked) return "tournamentDetail.nav.reasons.competitionNotStarted";
  if (locks.stageLocked) return "tournamentDetail.nav.reasons.noStages";
  if (locks.teamsLocked) return "tournamentDetail.nav.reasons.noTeams";
  return null;
}

/**
 * The Stream tab's gate: an official broadcast link, a participant live now, or
 * a past participant broadcast. The last is what keeps the tab after the event
 * ends, when the live read is no longer made at all.
 */
export function hasStreamSection(
  streams: TournamentStreams | undefined,
  vods: StreamVods | undefined
): boolean {
  return (
    (streams?.official?.length ?? 0) > 0 ||
    (streams?.participants?.length ?? 0) > 0 ||
    (vods?.vods?.length ?? 0) > 0
  );
}

export function buildTournamentSectionNav({
  tournamentId,
  status,
  stages,
  hasTeams = false,
  hasStreams = false,
  hasRules = false,
  hasMapPool = false,
  hasLeaderboard = false,
  hasPredictions = false,
  pathname
}: BuildTournamentSectionNavInput): TournamentSectionNavItem[] {
  const competitionStarted = hasPlayStarted(status, stages);
  const currentSection = sectionPath(pathname);
  // `stream`, `rules` and `maps` are present-or-absent rather than open-or-locked,
  // because a locked tab claims the content exists somewhere. They are filtered
  // from their display position so the rail keeps one order in every case.
  // `ranking` is the same for a different reason: only an individual Swiss stage has a personal table.
  const individualStages = stages.filter((stage) => stage.stage_type === "individual_swiss");
  const hasRanking = individualStages.length > 0;
  // A completed personal table keeps its tab open whatever the phase shows.
  const rankingOpen = competitionStarted || individualStages.some((stage) => stage.status === "completed");
  const order = competitionStarted ? competitionOrder : preCompetitionOrder;
  // By the phase alone, never by how many are live: a tab must not move under the pointer.
  const phaseOrder: TournamentSectionId[] =
    status === "live"
      ? ["overview", "stream", ...order.filter((id) => id !== "overview" && id !== "stream")]
      : order;
  const sections = phaseOrder.filter(
    (id) =>
      (id !== "stream" || hasStreams) &&
      (id !== "rules" || hasRules) &&
      (id !== "maps" || hasMapPool) &&
      (id !== "ranking" || hasRanking) &&
      (id !== "table" || hasLeaderboard) &&
      (id !== "predictions" || hasPredictions) &&
      (id !== "teams" || hasTeams || !competitionStarted)
  );

  return sections.map((id) => {
    const href =
      id === "overview"
        ? `/tournaments/${tournamentId}`
        : id === "bracket"
          ? resolveBracketHref(tournamentId, status, stages)
          : `/tournaments/${tournamentId}/${id}`;
    const phaseLocked =
      (competitionOnlySections.has(id) && !competitionStarted) ||
      (id === "ranking" && !rankingOpen);
    const stageLocked = id === "bracket" && competitionStarted && stages.length === 0;
    const teamsLocked = id === "teams" && !hasTeams;
    const reasonKey = resolveNavLockReason({ phaseLocked, stageLocked, teamsLocked });

    return {
      id,
      labelKey: `common.${id}`,
      href,
      active: currentSection === sectionPath(href),
      available: reasonKey === null,
      reasonKey
    };
  });
}

export type TournamentRailElement = {
  readonly scrollWidth: number;
  readonly clientWidth: number;
  scrollLeft: number;
  addEventListener(type: "scroll", listener: () => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: "scroll", listener: () => void): void;
  scrollBy(options: ScrollToOptions): void;
};

export type TournamentRailScrollState = {
  hasOverflow: boolean;
  canScrollPrevious: boolean;
  canScrollNext: boolean;
};

type TournamentRailMeasurementContainer = {
  readonly clientWidth: number;
};

type RailResizeObserver = {
  observe(target: TournamentRailElement | TournamentRailMeasurementContainer): void;
  disconnect(): void;
};

type RailResizeObserverFactory = (callback: () => void) => RailResizeObserver;

type WindowResizeTarget = {
  addEventListener(type: "resize", listener: () => void): void;
  removeEventListener(type: "resize", listener: () => void): void;
};

type ObserveTournamentRailOptions = {
  createResizeObserver?: RailResizeObserverFactory | null;
  measurementContainer?: TournamentRailMeasurementContainer;
  windowTarget?: WindowResizeTarget;
  requestAnimationFrame?: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame?: (id: number) => void;
};

const SCROLL_EDGE_TOLERANCE = 2;

export function getTournamentRailScrollState(
  rail: Pick<TournamentRailElement, "scrollWidth" | "clientWidth" | "scrollLeft">,
  availableWidth = rail.clientWidth
): TournamentRailScrollState {
  const maxScrollLeft = Math.max(0, rail.scrollWidth - rail.clientWidth);
  const hasOverflow = rail.scrollWidth - availableWidth > SCROLL_EDGE_TOLERANCE;

  return {
    hasOverflow,
    canScrollPrevious: hasOverflow && rail.scrollLeft > SCROLL_EDGE_TOLERANCE,
    canScrollNext: hasOverflow && maxScrollLeft - rail.scrollLeft > SCROLL_EDGE_TOLERANCE
  };
}

export function scrollTournamentRail(
  rail: TournamentRailElement,
  direction: -1 | 1,
  behavior: ScrollBehavior
) {
  rail.scrollBy({
    left: direction * Math.max(180, rail.clientWidth * 0.65),
    behavior
  });
}

/**
 * The platform `ResizeObserver`, adapted to `RailResizeObserver`; `null` where
 * the API is absent (SSR, older jsdom) and the rail has to fall back to window
 * resize events alone. Kept out of `observeTournamentRail` so that its option
 * plumbing stays a single flat choice: `undefined` means "use this default",
 * `null` means "observing is deliberately off".
 */
function defaultRailResizeObserverFactory(): RailResizeObserverFactory | null {
  if (typeof ResizeObserver === "undefined") return null;

  return (callback: () => void): RailResizeObserver => {
    const observer = new ResizeObserver(callback);
    return {
      observe(target) {
        observer.observe(target as Element);
      },
      disconnect() {
        observer.disconnect();
      }
    };
  };
}

export function observeTournamentRail(
  rail: TournamentRailElement,
  onChange: (state: TournamentRailScrollState) => void,
  options: ObserveTournamentRailOptions = {}
) {
  const requestFrame = options.requestAnimationFrame ?? window.requestAnimationFrame.bind(window);
  const cancelFrame = options.cancelAnimationFrame ?? window.cancelAnimationFrame.bind(window);
  const windowTarget = options.windowTarget ?? (typeof window === "undefined" ? null : window);
  const createResizeObserver =
    options.createResizeObserver === undefined
      ? defaultRailResizeObserverFactory()
      : options.createResizeObserver;
  let frameId: number | null = null;
  let disposed = false;

  const refresh = () => {
    if (disposed) return;
    if (frameId !== null) return;
    frameId = requestFrame(() => {
      frameId = null;
      if (!disposed) {
        onChange(
          getTournamentRailScrollState(
            rail,
            options.measurementContainer?.clientWidth ?? rail.clientWidth
          )
        );
      }
    });
  };

  rail.addEventListener("scroll", refresh, { passive: true });
  const resizeObserver = createResizeObserver?.(refresh) ?? null;
  if (resizeObserver) {
    resizeObserver.observe(rail);
    if (options.measurementContainer) {
      resizeObserver.observe(options.measurementContainer);
    }
  } else windowTarget?.addEventListener("resize", refresh);
  refresh();

  return {
    refresh,
    cleanup() {
      if (disposed) return;
      disposed = true;
      rail.removeEventListener("scroll", refresh);
      if (resizeObserver) resizeObserver.disconnect();
      else windowTarget?.removeEventListener("resize", refresh);
      if (frameId !== null) {
        cancelFrame(frameId);
        frameId = null;
      }
    }
  };
}
