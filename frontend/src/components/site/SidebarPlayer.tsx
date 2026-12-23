"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import DivisionIcon from "@/components/DivisionIcon";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import Image from "@/components/ui/image";
import { PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { useDisciplineMetadata, useDisciplines } from "@/hooks/useDisciplineMetadata";
import { ALL_DISCIPLINES, resolveWorkspaceAxis } from "@/lib/site/discipline-scope";
import { userQueryKeys } from "@/lib/users/query-keys";
import userService from "@/services/user.service";
import type { AuthProfile } from "@/stores/auth-profile.store";
import { useWorkspaceStore } from "@/stores/workspace.store";

/** Roles whose crest fits the card, the most played first. */
const RANKS = 3;

/** The signed-in player as the sidebar's own card: who they are and their rank by role. Opens the account menu. */
export function SidebarPlayer({ user }: Readonly<{ user: AuthProfile }>) {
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
        className="relative isolate flex min-h-16 items-center gap-3 overflow-hidden rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card-2)] px-2.5 py-2 transition-colors hover:border-[color:var(--aqt-border-3)] data-[state=open]:border-[color:var(--aqt-border-3)] group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:border-transparent group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:p-0"
      >
        {/* The card stands in its owner's colours, as the header above stands in the community's. */}
        {user.avatarUrl ? (
          <span
            aria-hidden
            className="absolute inset-0 -z-10 opacity-40 blur-xl saturate-150 group-data-[collapsible=icon]:hidden"
          >
            <Image src={user.avatarUrl} alt="" fill sizes="64px" className="object-cover" />
          </span>
        ) : null}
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
            <span className="mt-1.5 flex items-center justify-between gap-1">
              {ranks.map((rank) => (
                <span
                  key={`${rank.role.dimension}:${rank.role.role}`}
                  className="flex items-center gap-1"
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
      </RowButton>
    </PopoverTrigger>
  );
}
