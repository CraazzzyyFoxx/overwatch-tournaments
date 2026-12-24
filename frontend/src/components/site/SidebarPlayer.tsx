"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";

import DivisionIcon from "@/components/DivisionIcon";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { useDisciplineMetadata, useDisciplines } from "@/hooks/useDisciplineMetadata";
import { ALL_DISCIPLINES, resolveWorkspaceAxis } from "@/lib/site/discipline-scope";
import { userQueryKeys } from "@/lib/users/query-keys";
import { cn } from "@/lib/utils";
import userService from "@/services/user.service";
import type { AuthProfile } from "@/stores/auth-profile.store";
import { useWorkspaceStore } from "@/stores/workspace.store";

/** Roles whose crest fits the card, the most played first. */
const RANKS = 3;

/** The signed-in player at the sidebar's foot: who they are and their rank by role. Opens the account menu. */
export function SidebarPlayer({
  user,
  rail
}: Readonly<{
  user: AuthProfile;
  /** The communities' marks stand in a column of their own. */
  rail: boolean;
}>) {
  const t = useTranslations();
  const playerId = user.primaryLinkedPlayer?.playerId ?? null;
  const hostLockedWorkspaceId = useWorkspaceStore((state) => state.hostLockedWorkspaceId);
  const statsScope = useWorkspaceStore((state) => state.statsScope);
  const currentWorkspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);
  const gameScope = useWorkspaceStore((state) => state.gameScope);
  const axis = resolveWorkspaceAxis({
    hostLockedWorkspaceId,
    ownerWorkspaceId: null,
    statsScope,
    currentWorkspaceId
  });
  const { data: games } = useDisciplines(axis);
  // Ranks are one game's: the picked one, or under all games the first installed.
  const game =
    (gameScope === ALL_DISCIPLINES ? undefined : games?.find((item) => item.code === gameScope))
      ?.code ??
    games?.find((item) => item.enabled)?.code ??
    null;
  const ontology = useDisciplineMetadata(axis, game).data ?? null;
  const { data: ranks = [] } = useQuery({
    queryKey: userQueryKeys.sidebarRanks(playerId, game),
    // shortcut: the whole profile (edge-cached, 7 KB on the wire) for three crests, give ranks a read of their own if it shows in the profile's load
    queryFn: () => userService.getUserProfile(playerId as number, game, "all"),
    enabled: playerId !== null && game !== null,
    staleTime: 300_000,
    select: (profile) =>
      profile.roles
        .flatMap(({ role, division, division_grid_version: grid, tournaments }) =>
          role && division !== null ? [{ role, division, grid, tournaments }] : []
        )
        .sort((left, right) => right.tournaments - left.tournaments)
        .slice(0, RANKS)
  });
  const main = ranks[0];

  return (
    <PopoverTrigger asChild>
      <RowButton
        aria-label={`${user.username}, ${t("common.openMenu")}`}
        title={user.username}
        className={cn(
          "flex h-15.5 items-center rounded-[inherit] pr-3.5 hover:bg-[color:var(--aqt-overlay-3)] data-[state=open]:bg-[color:var(--aqt-overlay-3)] group-data-[collapsible=icon]:h-auto group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:rounded-xl group-data-[collapsible=icon]:p-0",
          // The picture stands under the marks and the name under the sections; with no marks, both under the community's own.
          rail ? "gap-8.75 pl-[5px]" : "gap-2.25 pl-4.25"
        )}
      >
        <span className="relative shrink-0">
          <PlayerAvatar
            user={{ name: user.username, avatar_url: user.avatarUrl ?? null }}
            size={44}
          />
          {main ? (
            <span className="absolute -bottom-1.5 -right-2 hidden group-data-[collapsible=icon]:block">
              <DivisionIcon
                division={main.division}
                tournamentGrid={main.grid}
                width={26}
                height={26}
              />
            </span>
          ) : null}
        </span>
        <span className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
          <span className="block truncate font-display text-ui font-bold leading-tight text-[color:var(--aqt-fg)]">
            {user.username}
          </span>
          {ranks.length > 0 ? (
            <span className="mt-1 flex items-center gap-3">
              {ranks.map((rank) => (
                <span
                  key={`${rank.role.dimension}:${rank.role.role}`}
                  className="flex items-center gap-[3px]"
                >
                  <PlayerRoleIcon role={rank.role} ontology={ontology} size={14} />
                  <DivisionIcon
                    division={rank.division}
                    tournamentGrid={rank.grid}
                    width={24}
                    height={24}
                    className="size-6"
                  />
                </span>
              ))}
            </span>
          ) : (
            <span className="block truncate text-label text-[color:var(--aqt-fg-dim)]">
              {user.primaryLinkedPlayer?.playerName ?? t("nav.app.myAccount")}
            </span>
          )}
        </span>
        <ChevronsUpDown
          aria-hidden
          className="size-4 shrink-0 text-[color:var(--aqt-fg-dim)] group-data-[collapsible=icon]:hidden"
        />
      </RowButton>
    </PopoverTrigger>
  );
}
