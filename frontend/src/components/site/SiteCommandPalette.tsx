"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { History, Home, Trophy, User } from "lucide-react";
import { useTranslations } from "next-intl";
import { useDebounce } from "use-debounce";

import { useSitePaletteOpen } from "@/components/site/shell-store";
import { useSiteNavGroups } from "@/components/site/SiteSidebar";
import { useLocalStorageState } from "@/hooks/useLocalStorageState";
import { getPlayerSlug, splitHandle } from "@/lib/player";
import { tournamentHref } from "@/lib/tournament/url";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { userQueryKeys } from "@/lib/users/query-keys";
import tournamentService from "@/services/tournament.service";
import userService from "@/services/user.service";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from "@craazzzyyfoxx/admin-kit/ui/command";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

/** The same key and shape as `usePlayerSearch`, so a reader keeps their history. */
const HISTORY_KEY = "player-search-history";
type RecentPlayer = { id: number; name: string };

const matches = (text: string, query: string) =>
  text.toLocaleLowerCase().includes(query.toLocaleLowerCase());

/** One search over the whole site: sections and tournaments filter on the client, players come from the server. */
export function SiteCommandPalette() {
  const t = useTranslations();
  const { push } = useRouter();
  const { open, setOpen } = useSitePaletteOpen();
  const [value, setValue] = useState("");
  const [query] = useDebounce(value.trim(), 250);
  const [history, setHistory] = useLocalStorageState<RecentPlayer[]>(HISTORY_KEY, []);
  const sections = useSiteNavGroups().flat();
  const typed = value.trim();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      setOpen(!useSitePaletteOpen.getState().open);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setOpen]);

  const tournaments = useQuery({
    queryKey: tournamentQueryKeys.palette(),
    queryFn: () => tournamentService.lookup("all"),
    enabled: open,
    staleTime: 5 * 60_000
  });
  const players = useQuery({
    queryKey: userQueryKeys.paletteSearch(query),
    queryFn: ({ signal }) => userService.searchUsers(query, signal),
    enabled: open && query.length >= 2,
    staleTime: 60_000,
    placeholderData: (previous) => (query.length >= 2 ? previous : undefined)
  });

  const go = (href: string) => {
    setOpen(false);
    setValue("");
    push(href);
  };
  const openPlayer = (player: RecentPlayer) => {
    setHistory((rows) => [player, ...rows.filter((row) => row.id !== player.id)].slice(0, 8));
    go(`/users/${getPlayerSlug(player.name)}`);
  };

  const shownSections = [
    { key: "home", href: "/", icon: Home, label: t("nav.app.home") },
    ...sections.map((item) => ({
      key: item.key,
      href: item.href,
      icon: item.icon,
      label: t(`nav.items.${item.key}.title` as Parameters<typeof t>[0])
    }))
  ].filter((item) => !typed || matches(item.label, typed));
  const shownTournaments = (tournaments.data ?? [])
    .filter((item) => !typed || matches(item.name, typed))
    .slice(0, typed ? 6 : 3);
  const shownPlayers = typed.length >= 2 ? (players.data ?? []).slice(0, 8) : [];
  const waiting = typed.length >= 2 && (players.isFetching || query !== typed);

  // Not mounted while closed: the kit's CommandDialog draws its sr-only heading outside the dialog, on every page.
  if (!open) return null;

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setValue("");
      }}
      title={t("nav.app.search")}
      description={t("nav.app.searchPlaceholder")}
      showCloseButton={false}
      className="top-[12vh] translate-y-0 sm:max-w-[600px]"
    >
      <Command shouldFilter={false}>
        <CommandInput
          value={value}
          onValueChange={setValue}
          placeholder={t("nav.app.searchPlaceholder")}
        />
        <CommandList label={t("nav.app.search")} className="max-h-[min(60vh,460px)]">
          <CommandEmpty>{waiting ? t("nav.search.searching") : t("nav.search.empty")}</CommandEmpty>
          {!typed && history.length > 0 ? (
            <CommandGroup heading={t("nav.app.recent")}>
              {history.slice(0, 4).map((player) => (
                <CommandItem
                  key={player.id}
                  value={`recent-${player.id}`}
                  onSelect={() => openPlayer(player)}
                >
                  <History aria-hidden />
                  <span className="truncate">{splitHandle(player.name).name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {shownPlayers.length > 0 ? (
            <CommandGroup heading={t("nav.items.users.title")}>
              {shownPlayers.map((player) => {
                const handle = splitHandle(player.name);
                return (
                  <CommandItem
                    key={player.id}
                    value={`player-${player.id}`}
                    onSelect={() => openPlayer({ id: player.id, name: player.name })}
                  >
                    <User aria-hidden />
                    <span className="truncate">
                      {handle.name}
                      <span className="text-[color:var(--aqt-fg-faint)]">{handle.suffix}</span>
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ) : null}
          {shownTournaments.length > 0 ? (
            <CommandGroup heading={t("nav.items.tournaments.title")}>
              {shownTournaments.map((item) => (
                <CommandItem
                  key={item.id}
                  value={`tournament-${item.id}`}
                  onSelect={() => go(tournamentHref(item.id))}
                >
                  <Trophy aria-hidden />
                  <span className="truncate">{item.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {shownSections.length > 0 ? (
            <CommandGroup heading={t("nav.app.sections")}>
              {shownSections.map((item) => (
                <CommandItem
                  key={item.key}
                  value={`section-${item.key}`}
                  onSelect={() => go(item.href)}
                >
                  <item.icon aria-hidden />
                  <span className="truncate">{item.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {waiting && shownPlayers.length === 0 ? (
            <div className="flex items-center gap-2 px-4 py-3 text-caption text-[color:var(--aqt-fg-dim)]">
              <Spinner />
              {t("nav.search.searching")}
            </div>
          ) : null}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
