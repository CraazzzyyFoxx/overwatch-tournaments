"use client";

import { Fragment, useId, type ReactNode } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, CircleCheck, Map as MapIcon, Swords, Users, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { LINKABLE_BLOCKERS, lobbyLetter } from "@/app/balancer/mix/pickup-chrome";
import { formatRelative } from "@/components/kit/format-time";
import { Section } from "@/components/site/open-layout";
import { useSignIn } from "@/components/site/SiteSidebar";
import {
  Stage,
  StageCard,
  StageSkeleton,
  STAGE_LINK_CLASS,
  STAGE_PANEL_CLASS,
  STAGE_TITLE_CLASS
} from "@/components/site/Stage";
import { TournamentStatusPill, type TournamentStatusVariant } from "@/components/tournaments/StatusPill";
import { GLASS_CLASS } from "@/components/tournaments/TournamentFacts";
import { PageStateCard } from "@/components/ui/page-state-card";
import { GameLabel } from "@/components/workspace/GameLabel";
import { WorkspaceAvatar, type WorkspaceAvatarSource } from "@/components/workspace/WorkspaceAvatar";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useCatalogEntities } from "@/hooks/useCatalogEntities";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { startText } from "@/lib/balancer/open-mixes";
import { useFormatter } from "@/lib/datetime/client";
import { cn } from "@/lib/utils";
import { customGameKeys, customGameService, type CustomGameListItem } from "@/services/custom-game.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import {
  hostName,
  lobbyViews,
  mixDay,
  mixPicture,
  weekdayNames,
  type LobbyView,
  type PlayDays
} from "./mix-activity";

/**
 * How often an open mix is read again while the page is on screen. Realtime topics are for a community's members, and
 * here a guest watches too.
 */
export const OPEN_REFRESH_MS = 60_000;

/** Passed only while the page spans several communities / games: then a mix names its own (spec §6.1). */
export type MixMarks = {
  communities?: Map<number, WorkspaceAvatarSource>;
  gameMarks?: Map<string, DisciplineDescriptor>;
};

/** A community that runs mixes, with its page. */
export type MixHost = WorkspaceAvatarSource & { slug: string };

const mixHref = (game: CustomGameListItem) => `/balancer/mix/${game.id}`;
const bold = (chunks: ReactNode) => (
  <b className="font-display text-heading font-bold tabular-nums text-[color:var(--aqt-fg)]">{chunks}</b>
);

type MixState = { status: TournamentStatusVariant; hue: string; text: "signupOpen" | "live" | "teamsReady" };

/** The one state of an open mix worth a word; `null` while its host is still putting it together. */
function mixState(game: CustomGameListItem): MixState | null {
  if (game.self_signup !== "closed") return { status: "open", hue: "var(--aqt-teal)", text: "signupOpen" };
  if (game.lobbies.some((lobby) => lobby.live_encounter_id != null)) {
    return { status: "live", hue: "var(--aqt-status-live)", text: "live" };
  }
  return game.status === "balanced"
    ? { status: "upcoming", hue: "var(--aqt-status-upcoming)", text: "teamsReady" }
    : null;
}

/** The picture of a mix in the list (`mixPicture`): the catalogue is read only when its own maps do not answer. */
function useMixPicture(game: CustomGameListItem, currentMapId: number | null = null): string | null | undefined {
  const played = game.maps.find((map) => map.image_path)?.image_path ?? null;
  const catalog = useCatalogEntities(game.discipline, "map", { enabled: currentMapId !== null || played === null });
  return mixPicture(game.id, currentMapId, played, catalog.data ?? (catalog.isPending ? undefined : []));
}

/**
 * What the page opens with. A mix that is on now: who hosts it, what each lobby is doing, how many seats are left and
 * a place in it one press away; other open ones stand under it. With nothing on, the last mix played and when the next
 * one is likely.
 */
export function MixStage({
  games,
  last,
  days,
  hosts,
  loading,
  error,
  onRetry,
  communities,
  gameMarks
}: Readonly<
  {
    /** The open mixes, the one to show first at the head. */
    games: CustomGameListItem[];
    /** The latest mix that was played; `null` when none was. */
    last: CustomGameListItem | null;
    days: PlayDays;
    /** The communities that run the most mixes; empty on one community's own page. */
    hosts: MixHost[];
    loading: boolean;
    /** Why the open mixes could not be read; `null` when they were. */
    error: Error[] | null;
    onRetry: () => void;
  } & MixMarks
>) {
  const t = useTranslations("mixes.stage");
  const common = useTranslations("common");
  const titleId = useId();
  const [lead, ...more] = games;

  if (error && !lead) {
    return (
      <PageStateCard
        state="error"
        title={t("errorTitle")}
        error={error}
        actionLabel={common("retry")}
        onAction={onRetry}
        className="w-full min-w-0 px-4 py-8"
      />
    );
  }
  if (loading && !lead) {
    return (
      <div role="status">
        <span className="sr-only">{t("loading")}</span>
        <StageSkeleton />
      </div>
    );
  }
  if (!lead && !last) return null;

  return (
    <Section labelledBy={titleId} className="min-w-0">
      {lead ? (
        <OpenStage
          // Another mix at the head is another sign-up: nothing of the previous one's stays.
          key={lead.id}
          game={lead}
          titleId={titleId}
          community={communities?.get(lead.workspace_id)}
          gameMarks={gameMarks}
        />
      ) : last ? (
        <IdleStage
          game={last}
          days={days}
          hosts={hosts}
          titleId={titleId}
          community={communities?.get(last.workspace_id)}
          gameMarks={gameMarks}
        />
      ) : null}
      {more.length > 0 ? (
        <ul aria-label={t("more")} className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {more.map((game) => (
            <li key={game.id} className="flex min-w-0">
              <MoreCard game={game} community={communities?.get(game.workspace_id)} />
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

type StageProps = {
  game: CustomGameListItem;
  titleId: string;
  community?: WorkspaceAvatarSource;
  gameMarks?: Map<string, DisciplineDescriptor>;
};

function OpenStage({ game, titleId, community, gameMarks }: Readonly<StageProps>) {
  const t = useTranslations("mixes.stage");
  const tStart = useTranslations("mixes.start");
  const format = useFormatter();
  const now = useMinuteClock();
  const detail = useQuery({
    queryKey: customGameKeys.stage(game.workspace_id, game.id),
    queryFn: () => customGameService.getById(game.id, game.workspace_id),
    refetchInterval: OPEN_REFRESH_MS,
    // Without it the stage only loses how many seats are taken.
    meta: { suppressErrorToast: true }
  });
  const { lobbies, waiting } = lobbyViews(game, detail.data);
  const current = lobbies.find((lobby) => lobby.state === "live" || lobby.state === "pregame")?.mapId ?? null;
  const picture = useMixPicture(game, current);
  const maps = useCatalogEntities(game.discipline, "map", {
    enabled: lobbies.some((lobby) => lobby.mapId !== null)
  }).data;
  const state = mixState(game);

  return (
    <Stage
      picture={picture}
      aside={<Lobbies lobbies={lobbies} waiting={waiting} maps={maps} loading={detail.isPending} />}
    >
      {state ? (
        <span className={GLASS_CLASS}>
          <TournamentStatusPill status={state.status}>{t(state.text)}</TournamentStatusPill>
        </span>
      ) : null}
      <StageName game={game} titleId={titleId}>
        <Byline
          parts={[
            community ? <Community key="community" workspace={community} /> : null,
            gameMarks ? <GameLabel key="game" code={game.discipline} games={gameMarks} /> : null,
            t("hostedBy", { name: hostName(game) }),
            // When it was put up says nothing beside when it begins.
            !game.starts_at && game.created_at && now !== null
              ? t("created", { time: formatRelative(format, game.created_at, now) })
              : null
          ]}
        />
      </StageName>
      <Facts>
        {game.starts_at ? (
          <Fact icon={CalendarClock}>{tStart("at", { date: startText(format, game.starts_at) })}</Fact>
        ) : null}
        <Fact icon={Users}>{t.rich("signedUp", { count: game.roster_count, b: bold })}</Fact>
        {game.matches_count > 0 ? (
          <Fact icon={Swords}>{t.rich("played", { count: game.matches_count, b: bold })}</Fact>
        ) : null}
      </Facts>
      <SignUp game={game} />
    </Stage>
  );
}

/**
 * The reader's way into the mix. The button is the mix's own signup: a guest signs in first, a missing account link is
 * named with the way to fix it, and whoever is in already is told so.
 */
function SignUp({ game }: Readonly<{ game: CustomGameListItem }>) {
  const t = useTranslations("mixes.stage");
  const self = useTranslations("mixes.self");
  const failed = useTranslations("mixes.failed");
  const queryClient = useQueryClient();
  const { status, user } = useAuthProfile();
  const accountId = user?.id ?? null;
  const signIn = useSignIn();
  const openAccountSettings = useAccountSettingsModalStore((store) => store.open);
  const signedIn = status === "authenticated";
  const known = signedIn || status === "anonymous" || status === "error";
  const open = game.self_signup !== "closed";

  const mine = useQuery({
    queryKey: customGameKeys.me(game.workspace_id, game.id, accountId),
    queryFn: () => customGameService.getMySeat(game.workspace_id, game.id),
    enabled: signedIn,
    refetchInterval: OPEN_REFRESH_MS,
    // The mix's own page asks again and says why.
    meta: { suppressErrorToast: true }
  });
  const join = useMutation({
    mutationFn: () => customGameService.joinMix(game.workspace_id, game.id),
    // The account that pressed, whoever is signed in by the time the answer comes.
    onMutate: () => accountId,
    onSuccess: (state, _input, account) => {
      queryClient.setQueryData(customGameKeys.me(game.workspace_id, game.id, account), state);
      void queryClient.invalidateQueries({ queryKey: customGameKeys.lists(game.workspace_id) });
      void queryClient.invalidateQueries({ queryKey: customGameKeys.stage(game.workspace_id, game.id) });
    },
    // Refused: the signup moved on since the page last asked.
    onError: () => void mine.refetch(),
    meta: { errorTitle: failed("join") }
  });

  // A query keeps the answer it had: after signing out it is still about the account that left.
  const state = signedIn ? mine.data : undefined;
  const seat = state?.seat ?? null;
  const blocker = open && seat === null ? (state?.policy.join_blocker ?? null) : null;
  const linkable = blocker !== null && LINKABLE_BLOCKERS[blocker] === true;
  const pending = !known || (signedIn && mine.isPending);
  // With no answer about the reader the button stays: joining asks the server anyway, and it says why not.
  const offered = open && seat === null && (state === undefined || state.policy.can_join);
  const note =
    seat !== null
      ? seat.participation === "benched"
        ? self("seat.benched")
        : game.lobby_count > 1 && seat.current_lobby !== null
          ? self("inLobby", { letter: lobbyLetter(seat.current_lobby) })
          : t("joined")
      : blocker !== null && blocker !== "signup_closed" && blocker !== "mix_closed"
        ? self(`blocker.${blocker}`)
        : null;

  return (
    <div className="relative z-10 mt-1 flex max-w-full flex-col items-start gap-3">
      <p role="status" className="flex items-center gap-2 text-ui text-[color:var(--aqt-fg)] empty:hidden">
        {seat !== null ? <CircleCheck aria-hidden className="size-[18px] shrink-0 text-[color:var(--aqt-teal)]" /> : null}
        {note}
      </p>
      <div className="flex flex-wrap gap-2.5">
        {offered ? (
          <Button disabled={pending || join.isPending} onClick={signedIn ? () => join.mutate() : signIn}>
            {self("join")}
          </Button>
        ) : null}
        {linkable ? <Button onClick={() => openAccountSettings("profile")}>{self("fixLinks")}</Button> : null}
        <Button asChild variant={seat !== null ? "default" : "outline"}>
          <Link href={mixHref(game)}>{t(seat !== null ? "openMix" : "watch")}</Link>
        </Button>
      </div>
    </div>
  );
}

/** What every lobby is doing and how full it is. */
function Lobbies({
  lobbies,
  waiting,
  maps,
  loading
}: Readonly<{
  lobbies: LobbyView[];
  waiting: number;
  maps: CatalogEntityRead[] | undefined;
  loading: boolean;
}>) {
  const t = useTranslations("mixes.stage");
  const room = useTranslations("mixes.room");
  const several = lobbies.length > 1;

  const title = (lobby: LobbyView) => {
    if (lobby.state === "live") return t("match", { number: lobby.match });
    if (lobby.state === "ready") return t("teamsReady");
    if (lobby.state === "idle") return t("gathering");
    return room(`state.${lobby.state}`);
  };
  const detail = ({ state, seats, mapId }: LobbyView) => {
    if (state !== "idle") return maps?.find((map) => map.id === mapId)?.name ?? null;
    if (seats === null) return null;
    return seats.taken < seats.all ? t("need", { count: seats.all - seats.taken }) : t("full");
  };

  return (
    <div className={cn(STAGE_PANEL_CLASS, "py-1")}>
      <ul className="divide-y divide-[color:var(--aqt-overlay-border)]">
        {lobbies.map((lobby) => (
          <li key={lobby.index} className="flex gap-3 py-3">
            {several ? (
              <span className="grid size-[34px] shrink-0 place-items-center rounded-lg bg-[color:var(--aqt-overlay-4)] font-display text-ui font-bold text-[color:var(--aqt-fg)]">
                {lobbyLetter(lobby.index)}
              </span>
            ) : null}
            <div className="min-w-0 flex-1">
              <b className="block truncate font-display text-ui font-semibold text-[color:var(--aqt-fg)]">{title(lobby)}</b>
              <span className="block truncate text-caption text-[color:var(--aqt-fg-muted)] empty:hidden">
                {detail(lobby)}
              </span>
              {lobby.seats ? (
                <Seats {...lobby.seats} teams={lobby.state !== "idle"} />
              ) : loading ? (
                <Skeleton className="mt-2 h-2 w-full" />
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {waiting > 0 ? (
        <p className="border-t border-[color:var(--aqt-overlay-border)] py-3 text-caption text-[color:var(--aqt-fg-muted)]">
          {t("waiting", { count: waiting })}
        </p>
      ) : null}
    </div>
  );
}

/** A lobby's seats: the two teams in their colours once formed, one colour while they gather. */
function Seats({ taken, all, teams }: Readonly<{ taken: number; all: number; teams: boolean }>) {
  const t = useTranslations("mixes.stage");
  return (
    <>
      <span className="sr-only">{t("seats", { taken, all })}</span>
      <span aria-hidden className="mt-2 flex gap-1">
        {Array.from({ length: all }, (_, seat) => (
          <span
            key={seat}
            className={cn(
              "h-2 flex-1 rounded-[3px]",
              seat >= taken
                ? "bg-[color:var(--aqt-overlay-4)]"
                : teams && seat >= all / 2
                  ? "bg-[color:var(--aqt-amber)]"
                  : "bg-[color:var(--aqt-teal)]"
            )}
          />
        ))}
      </span>
    </>
  );
}

function IdleStage({
  game,
  days,
  hosts,
  titleId,
  community,
  gameMarks
}: Readonly<StageProps & { days: PlayDays; hosts: MixHost[] }>) {
  const t = useTranslations("mixes.stage");
  const format = useFormatter();
  const picture = useMixPicture(game);
  const day = mixDay(game, format);
  const maps = game.maps.slice(0, 2).map((map) => map.name);

  return (
    <Stage picture={picture} aside={<NextMix days={days} hosts={hosts} />}>
      <p className="text-ui text-[color:var(--aqt-fg-muted)]">
        {day ? t("last", { date: format.dateTime(day, { day: "numeric", month: "long" }) }) : null}
      </p>
      <StageName game={game} titleId={titleId}>
        <Byline
          parts={[
            community ? <Community key="community" workspace={community} /> : null,
            gameMarks ? <GameLabel key="game" code={game.discipline} games={gameMarks} /> : null,
            t("host", { name: hostName(game) })
          ]}
        />
      </StageName>
      <Facts>
        <Fact icon={Users}>{t.rich("players", { count: game.players_count, b: bold })}</Fact>
        <Fact icon={Swords}>{t.rich("matches", { count: game.matches_count, b: bold })}</Fact>
        {maps.length > 0 ? (
          <Fact icon={MapIcon}>
            {game.maps_count > maps.length
              ? t("mapsMore", { names: maps.join(", "), count: game.maps_count - maps.length })
              : maps.join(", ")}
          </Fact>
        ) : null}
      </Facts>
      <div className="relative z-10 mt-1">
        <Button asChild variant="outline">
          <Link href={mixHref(game)}>{t("results")}</Link>
        </Button>
      </div>
    </Stage>
  );
}

const BAR_PX = 44;

/** When the next mix is likely: the day mixes usually fall on, and the communities that run the most of them. */
function NextMix({ days, hosts }: Readonly<{ days: PlayDays; hosts: MixHost[] }>) {
  const t = useTranslations("mixes.stage");
  const format = useFormatter();
  const names = weekdayNames(format);
  const most = Math.max(...days.counts);

  return (
    <section aria-label={t("next")} className={STAGE_PANEL_CLASS}>
      <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("next")}</p>
      {days.usual !== null ? (
        <>
          <p className="mt-0.5 font-display text-heading font-bold text-[color:var(--aqt-fg)]">
            {t("usually", { day: String(days.usual), evening: String(days.evening) })}
          </p>
          <ul
            aria-label={t("days")}
            className="mb-3 mt-2 grid grid-cols-7 items-end gap-1.5 text-center text-label text-[color:var(--aqt-fg-dim)]"
          >
            {days.counts.map((count, day) => (
              <li
                key={names[day]}
                className={cn("flex flex-col items-center gap-1", day === days.usual && "text-[color:var(--aqt-fg)]")}
              >
                <span
                  className={cn("font-semibold tabular-nums", day === days.usual && "text-[color:var(--aqt-teal)]")}
                >
                  {count > 0 ? format.number(count) : null}
                </span>
                <span
                  aria-hidden
                  className={cn(
                    "w-full rounded-t-[5px] rounded-b-[2px]",
                    day === days.usual
                      ? "bg-gradient-to-b from-[color:var(--aqt-teal)] to-[color:color-mix(in_srgb,var(--aqt-teal)_45%,transparent)]"
                      : "bg-[color:var(--aqt-overlay-4)]"
                  )}
                  style={{ height: Math.max(3, (count / most) * BAR_PX) }}
                />
                <span className="inline-block first-letter:uppercase">{names[day]}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className={cn("text-caption text-[color:var(--aqt-fg-muted)]", days.usual === null && "mt-1")}>
        {t(hosts.length > 0 ? "whereHosts" : "where")}
      </p>
      {hosts.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-2">
          {hosts.map((host) => (
            <li key={host.id} className="flex min-w-0 max-w-full">
              <Link
                href={`/workspace/${host.slug}`}
                prefetch={false}
                className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-overlay-3)] pe-2.5 ps-1.5 text-caption font-semibold text-[color:var(--aqt-fg)] transition-colors hover:border-[color:var(--aqt-teal)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
              >
                <WorkspaceAvatar workspace={host} size={20} />
                <span className="truncate">{host.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function MoreCard({ game, community }: Readonly<{ game: CustomGameListItem; community?: WorkspaceAvatarSource }>) {
  const t = useTranslations("mixes.stage");
  const tStart = useTranslations("mixes.start");
  const format = useFormatter();
  const picture = useMixPicture(game);
  const state = mixState(game);
  return (
    <StageCard
      href={mixHref(game)}
      picture={picture}
      state={state ? t(state.text) : undefined}
      hue={state?.hue}
      name={game.name}
      // The start goes first: a narrow card cuts the end of the line.
      line={[
        game.starts_at ? tStart("at", { date: startText(format, game.starts_at) }) : null,
        community?.name,
        t("hostedBy", { name: hostName(game) })
      ]
        .filter(Boolean)
        .join(" · ")}
    />
  );
}

function StageName({
  game,
  titleId,
  children
}: Readonly<{ game: CustomGameListItem; titleId: string; children: ReactNode }>) {
  return (
    // A long name breaks before it leaves the shade for the bright half of the picture.
    <div className="min-w-0 max-w-full lg:max-w-[40rem]">
      <h2 id={titleId} className={STAGE_TITLE_CLASS}>
        <Link href={mixHref(game)} prefetch={false} className={STAGE_LINK_CLASS}>
          {game.name}
        </Link>
      </h2>
      {children}
    </div>
  );
}

/** Whose mix it is, facts joined by a dim middle dot (DESIGN §4). */
function Byline({ parts }: Readonly<{ parts: ReactNode[] }>) {
  return (
    <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui text-[color:var(--aqt-fg-muted)]">
      {parts.filter(Boolean).map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <span aria-hidden className="text-[color:var(--aqt-fg-dim)]">
              ·
            </span>
          ) : null}
          {typeof part === "string" ? <span>{part}</span> : part}
        </Fragment>
      ))}
    </p>
  );
}

function Community({ workspace }: Readonly<{ workspace: WorkspaceAvatarSource }>) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <WorkspaceAvatar workspace={workspace} size={24} />
      <span className="truncate">{workspace.name}</span>
    </span>
  );
}

function Facts({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-ui text-[color:var(--aqt-fg-muted)]">{children}</ul>
  );
}

function Fact({ icon: Icon, children }: Readonly<{ icon: LucideIcon; children: ReactNode }>) {
  return (
    <li className="inline-flex min-w-0 items-center gap-2">
      <Icon aria-hidden className="size-[18px] shrink-0 text-[color:var(--aqt-teal)]" />
      <span>{children}</span>
    </li>
  );
}
