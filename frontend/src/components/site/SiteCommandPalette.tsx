"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent
} from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Command as CommandPrimitive } from "cmdk";
import { ArrowLeft, Home, Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useDebounce } from "use-debounce";

import { AllFoundItem, Found, SearchItem, type SearchTarget } from "@/components/site/SearchItem";
import { useSitePaletteOpen } from "@/components/site/shell-store";
import { useActiveEvents, useActiveTournaments } from "@/components/site/SidebarNow";
import { useSiteNavGroups } from "@/components/site/SiteSidebar";
import { TournamentStatusPill } from "@/components/tournaments/StatusPill";
import { useSidebar } from "@/components/ui/sidebar";
import { useLocalStorageState } from "@/hooks/useLocalStorageState";
import { formatDateRange } from "@/lib/datetime";
import { useFormatter } from "@/lib/datetime/client";
import { getPlayerSlug } from "@/lib/player";
import { ALL_DISCIPLINES } from "@/lib/site/discipline-scope";
import { SEARCH_HISTORY_KEY, searchQueryKeys } from "@/lib/site/search";
import { getSocialProviderConfig } from "@/lib/social/providers";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { displayStatus } from "@/lib/tournament/status";
import { tournamentHref } from "@/lib/tournament/url";
import searchService from "@/services/search.service";
import tournamentService from "@/services/tournament.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { FoundPlayer, FoundTournament } from "@/types/search.types";
import type { Tournament } from "@/types/tournament.types";
import { useErrorShown } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Command, CommandGroup, CommandList } from "@craazzzyyfoxx/admin-kit/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@craazzzyyfoxx/admin-kit/ui/dialog";

const RECENT_LIMIT = 5;
/** A row saved in the browser. While the search opened players only, it was `{ id, name }`. */
type SavedTarget = Pick<SearchTarget, "id" | "name"> & Partial<SearchTarget>;

const MIN_QUERY = 2;

const LATIN_KEYS = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const CYRILLIC_KEYS = "йцукенгшщзхъфывапролджэячсмитьбю";
/** The same keys on the other layout: "cnfnbcnbrf" is "статистика". */
const otherLayout = (text: string) =>
  Array.from(
    text,
    (key) => CYRILLIC_KEYS[LATIN_KEYS.indexOf(key)] ?? LATIN_KEYS[CYRILLIC_KEYS.indexOf(key)] ?? key
  ).join("");

/**
 * How closely a section's title answers the query, on the scale of the server's `rank`, and the title cut as the server
 * cuts names. `Infinity` when it does not answer.
 */
function matchTitle(title: string, query: string): { rank: number; parts: string[] } {
  const name = title.toLowerCase();
  const typed = query.toLowerCase();
  const [closest] = [typed, otherLayout(typed)]
    .map((text, reading) => {
      const begins = name.startsWith(text);
      const start = begins ? 0 : name.indexOf(` ${text}`) + 1;
      const end = start + text.length;
      const rank = name === text ? 0 : begins ? 10 : start > 0 ? 20 : Infinity;
      return {
        rank: rank + reading,
        parts: [title.slice(0, start), title.slice(start, end), title.slice(end)]
      };
    })
    .sort((left, right) => left.rank - right.rank);
  return closest;
}

const onVisibleHeight = (notify: () => void) => {
  window.visualViewport?.addEventListener("resize", notify);
  return () => window.visualViewport?.removeEventListener("resize", notify);
};
/** What the on-screen keyboard leaves of the screen: neither `dvh` nor a fixed box shrinks for it. */
const visibleHeight = () => {
  const viewport = window.visualViewport;
  return viewport ? Math.round(viewport.height * viewport.scale) : undefined;
};

/** One search over the whole site, or over the community whose own site this is. */
export function SiteCommandPalette() {
  const { open, setOpen } = useSitePaletteOpen();
  // Read here, not in the open palette: the hook answers a tick late, and the list would jump.
  const [saved, setSaved] = useLocalStorageState<SavedTarget[]>(SEARCH_HISTORY_KEY, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // By the key, not the letter: on a Russian layout it types "л".
      if (
        event.code !== "KeyK" ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      )
        return;
      const { open: shown, setOpen: show } = useSitePaletteOpen.getState();
      // Another text field keeps its own Ctrl+K; the search's field closes the search.
      const target = event.target as HTMLElement | null;
      if (!shown && (target?.matches?.("input, textarea") || target?.isContentEditable)) return;
      event.preventDefault();
      show(!shown);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Not mounted while closed: every opening starts from an empty query.
  return open ? (
    <Palette
      onClose={() => setOpen(false)}
      recent={saved.slice(0, RECENT_LIMIT).map((target) => ({
        kind: "player",
        href: `/users/${getPlayerSlug(target.name)}`,
        ...target
      }))}
      onOpened={(target) =>
        setSaved((rows) =>
          [
            target,
            ...rows.filter(({ kind = "player", id }) => kind !== target.kind || id !== target.id)
          ].slice(0, RECENT_LIMIT)
        )
      }
      onForget={() => setSaved([])}
    />
  ) : null;
}

type Item = { target: SearchTarget } & Pick<
  ComponentProps<typeof SearchItem>,
  "parts" | "detail" | "fact" | "icon"
>;
interface Group {
  key: string;
  heading: string;
  items: Item[];
  /** The page that lists everything found, when that is more than is shown. */
  all?: { href: string; label: string };
}

function Palette({
  onClose,
  recent,
  onOpened,
  onForget
}: Readonly<{
  onClose: () => void;
  recent: SearchTarget[];
  onOpened: (target: SearchTarget) => void;
  onForget: () => void;
}>) {
  const t = useTranslations();
  const format = useFormatter();
  const { push } = useRouter();
  const { isMobile } = useSidebar();
  const height = useSyncExternalStore(onVisibleHeight, visibleHeight);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const host = useWorkspaceStore((state) => state.hostLockedWorkspaceId);
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const scope = host ?? "all";

  const [value, setValue] = useState("");
  /** The row the reader moved to; `null` is the first one, whatever the answer puts there. */
  const [picked, setPicked] = useState<string | null>(null);
  /** The query Enter was pressed for before its answer came. */
  const entered = useRef<string | null>(null);
  const typed = value.trim();
  const idle = typed.length < MIN_QUERY;
  const [query, { flush }] = useDebounce(typed, 150);

  const found = useQuery({
    queryKey: searchQueryKeys.site(scope, query),
    queryFn: ({ signal }) => searchService.search(query, scope, signal),
    enabled: query.length >= MIN_QUERY,
    // The last answer stands while the same word is being typed on, so the list does not blink.
    placeholderData: (previous, asked) => {
      const before = String(asked?.queryKey.at(-1) ?? "");
      return before && (query.startsWith(before) || before.startsWith(query))
        ? previous
        : undefined;
    },
    // The box says at once that the search failed, offline too, and offers to repeat it.
    retry: false,
    networkMode: "always",
    meta: { suppressErrorToast: true }
  });
  useErrorShown(found.error);
  const answered = !idle && query === typed && !found.isPending && !found.isPlaceholderData;
  const failed = answered && found.isLoadingError;

  const { isPending: activePending } = useActiveTournaments();
  const active = useActiveEvents("all").filter(
    ({ tournament }) => host === null || tournament.workspace_id === host
  );
  const latest = useQuery({
    queryKey: tournamentQueryKeys.latest(scope),
    queryFn: () => tournamentService.listTournaments({ workspaceId: scope, perPage: 3 }),
    enabled: idle && !activePending && active.length === 0,
    meta: { suppressErrorToast: true }
  });

  const pages: Item[] = [
    { target: { kind: "page", id: "home", name: t("nav.app.home"), href: "/" }, icon: Home },
    ...useSiteNavGroups()
      .flat()
      .map(({ key, href, icon }): Item => {
        const name = t(`nav.items.${key}.title` as Parameters<typeof t>[0]);
        return { target: { kind: "page", id: key, name, href }, icon };
      })
  ];

  const playerItem = ({
    id,
    name,
    avatar_url,
    account,
    parts,
    tournaments_count
  }: FoundPlayer): Item => ({
    target: { kind: "player", id, name, href: `/users/${getPlayerSlug(name)}`, image: avatar_url },
    parts: account ? undefined : parts,
    detail: account
      ? t.rich("nav.search.via", {
          handle: () => <Found parts={parts} />,
          provider: getSocialProviderConfig(account.provider).label
        })
      : undefined,
    fact: tournaments_count > 0 ? t("nav.app.tournamentsCount", { count: tournaments_count }) : null
  });
  const tournamentItem = (
    tournament: Pick<FoundTournament, "id" | "name" | "slug"> &
      Pick<Tournament, "logo_url" | "cover_image_url"> & {
        start_date: string | Date | null;
        end_date: string | Date | null;
      },
    community: FoundTournament["workspace"] | undefined,
    parts?: string[]
  ): Item => ({
    target: {
      kind: "tournament",
      id: tournament.id,
      name: tournament.name,
      href: tournamentHref(tournament),
      image: tournament.logo_url ?? tournament.cover_image_url ?? community?.icon_url,
      // "Moonrise Cup" by Moonrise: one Moonrise is enough.
      detail:
        host === null &&
        !tournament.name.toLowerCase().includes(community?.name.toLowerCase() ?? "")
          ? community?.name
          : undefined
    },
    parts,
    fact:
      tournament.start_date && tournament.end_date
        ? formatDateRange(format, tournament.start_date, tournament.end_date)
        : null
  });

  function idleGroups(): Group[] {
    const now = (
      active.length > 0 ? active.map(({ tournament }) => tournament) : (latest.data?.results ?? [])
    ).slice(0, 3);
    return [
      {
        key: "recent",
        heading: t("nav.app.recent"),
        items: recent.flatMap((target): Item[] => {
          // In today's language, and gone when the viewed games no longer have it.
          if (target.kind === "page") return pages.filter(({ target: { id } }) => id === target.id);
          const shownBelow = target.kind === "tournament" && now.some(({ id }) => id === target.id);
          return shownBelow ? [] : [{ target }];
        })
      },
      {
        key: "now",
        heading: active.length > 0 ? t("nav.app.now") : t("nav.search.latest"),
        items: now.map((item) =>
          tournamentItem(
            item,
            workspaces.find(({ id }) => id === item.workspace_id)
          )
        )
      }
    ].filter(({ items }) => items.length > 0);
  }

  function foundGroups(): Group[] {
    const data = found.data;
    // Sections are known at once, but they wait for the answer: rows put above them would move the list.
    if (!data && !failed) return [];
    const list = encodeURIComponent(typed);
    const sections = pages
      .map((item) => {
        const { rank, parts } = matchTitle(item.target.name, typed);
        return { rank, item: { ...item, parts } };
      })
      .filter(({ rank }) => rank < Infinity)
      .sort((left, right) => left.rank - right.rank)
      .slice(0, 3);
    const groups: (Group & { rank: number })[] = [];
    if (data) {
      const { players, tournaments, teams, workspaces: communities, similar } = data;
      groups.push(
        {
          key: "players",
          heading: similar ? t("nav.search.similar") : t("nav.items.users.title"),
          rank: players.rank,
          // Look-alikes are a guess: no place for them beside a section that is what was typed.
          items: similar && sections.length > 0 ? [] : players.results.map(playerItem),
          all:
            !similar && players.total > players.results.length
              ? {
                  href: `/users?query=${list}`,
                  label: t("nav.search.allPlayers", { count: players.total })
                }
              : undefined
        },
        {
          key: "tournaments",
          heading: t("nav.items.tournaments.title"),
          rank: tournaments.rank,
          items: tournaments.results.map((item) =>
            tournamentItem(item, item.workspace, item.parts)
          ),
          all:
            tournaments.total > tournaments.results.length
              ? {
                  href: `/tournaments?q=${list}`,
                  label: t("nav.search.allTournaments", { count: tournaments.total })
                }
              : undefined
        },
        {
          key: "teams",
          heading: t("nav.search.teams"),
          rank: teams.rank,
          items: teams.results.map(({ id, name, parts, image_url, tournament }) => ({
            target: {
              kind: "team",
              id,
              name,
              href: tournamentHref(tournament, `/teams?q=${encodeURIComponent(name)}`),
              image: image_url,
              detail: tournament.name
            },
            parts,
            fact:
              tournament.start_date && tournament.end_date
                ? formatDateRange(format, tournament.start_date, tournament.end_date)
                : null
          }))
        },
        {
          key: "workspaces",
          heading: t("nav.items.communities.title"),
          rank: communities.rank,
          items: communities.results.map(
            ({ id, name, slug, parts, icon_url, tournaments_count }) => ({
              target: { kind: "workspace", id, name, href: `/workspace/${slug}`, image: icon_url },
              parts,
              fact: t("nav.app.tournamentsCount", { count: tournaments_count })
            })
          )
        }
      );
    }
    groups.push({
      key: "pages",
      heading: t("nav.app.sections"),
      rank: sections[0]?.rank ?? Infinity,
      items: sections.map(({ item }) => item)
    });
    return groups
      .filter(({ items }) => items.length > 0)
      .sort((left, right) => left.rank - right.rank);
  }

  const groups = idle ? idleGroups() : foundGroups();
  const rows = groups.flatMap((group) => [
    ...group.items.map((item) => ({
      value: `${group.key}:${item.target.kind}-${item.target.id}`,
      href: item.target.href,
      target: item.target
    })),
    ...(group.all ? [{ value: `${group.key}:all`, href: group.all.href, target: null }] : [])
  ]);
  const moved = rows.find((row) => row.value === picked);
  const current = moved ?? rows[0];
  const running = new Map(
    active.map(({ tournament, variant }) => [tournament.id, { tournament, variant }])
  );

  /** Opens a row; without an event, by Enter. */
  const follow = (
    { href, target }: Pick<(typeof rows)[number], "href" | "target">,
    event?: MouseEvent
  ) => {
    if (target) onOpened(target);
    else {
      // The search looks everywhere, its "all 26" opens a page that follows the community and game picked on the left.
      const store = useWorkspaceStore.getState();
      if (store.statsScope !== "all") store.setStatsScope("all");
      if (href.startsWith("/tournaments") && store.gameScope !== ALL_DISCIPLINES)
        store.setGameScope(ALL_DISCIPLINES);
    }
    // A middle or modified click is the browser's: it opens a tab, and the search stays for the next one.
    if (event && (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey))
      return;
    event?.preventDefault();
    onClose();
    // On the next task: a changed scope makes `WorkspaceBootstrap` replace the address, which would undo this one.
    setTimeout(() => push(href));
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    // cmdk takes every Enter for its rows, that of the buttons beside the field too.
    if (event.target !== input.current) {
      (event.target as HTMLElement).click();
      return;
    }
    // One letter asks for nothing yet: the rows under it answer no query.
    if (!typed || answered || moved) {
      if (current) follow(current);
      return;
    }
    // Typed fast: the rows on the screen still answer what was typed before.
    entered.current = typed;
    flush();
  };
  useEffect(() => {
    if (!answered || entered.current !== typed) return;
    entered.current = null;
    if (!failed && current) follow(current);
  });

  // cmdk names the active row to a screen reader only when it moved there itself.
  const nameActiveRow = () => {
    const row =
      current && scroller.current?.querySelector(`[data-value="${CSS.escape(current.value)}"]`);
    if (row) input.current?.setAttribute("aria-activedescendant", row.id);
    else input.current?.removeAttribute("aria-activedescendant");
  };
  useEffect(nameActiveRow);

  const onType = (next: string) => {
    entered.current = null;
    setValue(next);
    setPicked(null);
    scroller.current?.scrollTo({ top: 0 });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        variant="panel"
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
          nameActiveRow();
        }}
        className="top-[12vh] max-w-[640px] translate-y-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:rounded-none max-md:border-0 max-md:bg-background"
      >
        <DialogTitle className="sr-only">{t("nav.app.search")}</DialogTitle>
        <Command
          label={t("nav.app.search")}
          shouldFilter={false}
          vimBindings={false}
          loop
          value={current?.value ?? ""}
          onValueChange={(next) => setPicked(next === rows[0]?.value ? null : next)}
          onKeyDown={onKeyDown}
          style={isMobile ? { height } : undefined}
          className="min-h-0 max-md:pt-[env(safe-area-inset-top)]"
        >
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-[color:var(--aqt-border)] pl-4 pr-3 max-md:gap-1 max-md:px-1.5">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("common.back")}
              onClick={onClose}
              className="size-11 md:hidden [&_svg]:size-5"
            >
              <ArrowLeft aria-hidden />
            </Button>
            <Search
              aria-hidden
              className="size-5 shrink-0 text-[color:var(--aqt-fg-faint)] max-md:hidden"
            />
            <CommandPrimitive.Input
              ref={input}
              value={value}
              onValueChange={onType}
              maxLength={100}
              autoCapitalize="none"
              enterKeyHint="go"
              placeholder={t(
                host === null ? "nav.app.searchPlaceholder" : "nav.search.placeholderTenant"
              )}
              className="h-full min-w-0 flex-1 bg-transparent text-base text-[color:var(--aqt-fg)] outline-hidden placeholder:text-[color:var(--aqt-fg-dim)]"
            />
            {value ? (
              <Button
                variant="ghost"
                size="icon-toolbar"
                aria-label={t("nav.search.clear")}
                onClick={() => {
                  onType("");
                  input.current?.focus();
                }}
                className="max-md:size-11"
              >
                <X aria-hidden />
              </Button>
            ) : null}
          </div>

          <div
            ref={scroller}
            className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(0.5rem,env(safe-area-inset-bottom))] md:max-h-[min(60vh,456px)]"
          >
            {/* Over the first group's heading, but outside the listbox: a listbox holds options only. */}
            {groups[0]?.key === "recent" ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  onForget();
                  input.current?.focus();
                }}
                className="absolute right-2 top-3 z-[1] h-7 px-2 text-[color:var(--aqt-fg-muted)]"
              >
                {t("nav.search.forget")}
              </Button>
            ) : null}
            <CommandList label={t("nav.app.search")} className="max-h-none overflow-visible">
              {groups.map((group) => (
                <CommandGroup
                  key={group.key}
                  heading={group.heading}
                  className="overflow-visible px-2 pb-0 pt-1 max-md:px-1.5 [&_[cmdk-group-heading]]:px-2.5"
                >
                  {group.items.map(({ target, ...item }) => {
                    const live =
                      target.kind === "tournament" ? running.get(Number(target.id)) : undefined;
                    return (
                      <SearchItem
                        key={`${target.kind}-${target.id}`}
                        value={`${group.key}:${target.kind}-${target.id}`}
                        target={target}
                        {...item}
                        size={isMobile ? 40 : 32}
                        status={
                          live ? (
                            <TournamentStatusPill status={live.variant}>
                              {t(`common.statusBadge.${displayStatus(live.tournament)}`)}
                            </TournamentStatusPill>
                          ) : null
                        }
                        onFollow={(event) => follow({ href: target.href, target }, event)}
                      />
                    );
                  })}
                  {group.all ? (
                    <AllFoundItem
                      value={`${group.key}:all`}
                      {...group.all}
                      onFollow={(event) => follow({ href: group.all!.href, target: null }, event)}
                    />
                  ) : null}
                </CommandGroup>
              ))}
            </CommandList>
            {failed ? (
              <div
                role="alert"
                className="flex flex-col items-center gap-3 px-5 py-10 text-center text-body text-[color:var(--aqt-fg-muted)]"
              >
                {t("nav.search.failed")}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void found.refetch();
                    input.current?.focus();
                  }}
                >
                  {t("common.retry")}
                </Button>
              </div>
            ) : (
              <p
                role="status"
                className={
                  rows.length > 0
                    ? "sr-only"
                    : "px-5 py-12 text-center text-body text-[color:var(--aqt-fg-muted)] empty:hidden"
                }
              >
                {idle
                  ? null
                  : answered
                    ? t("nav.search.found", { count: rows.length, query: typed })
                    : t("nav.search.searching")}
              </p>
            )}
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
