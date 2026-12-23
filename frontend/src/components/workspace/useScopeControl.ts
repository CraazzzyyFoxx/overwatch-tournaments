"use client";

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { useScopePillOpen } from "@/components/workspace/scope-pill-store";
import { useGameDescriptors } from "@/hooks/useGameDescriptors";
import { useGameScope } from "@/hooks/useGameScope";
import {
  ALL_DISCIPLINES,
  DISCIPLINE_PARAM,
  pageClassOf,
  type PillGame
} from "@/lib/site/discipline-scope";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import type { WorkspaceListItem } from "@/types/workspace.types";

type MarkSource = Pick<DisciplineDescriptor, "code" | "name" | "short_name" | "icon">;

/**
 * What the site is viewed as, a community and a game, with the writes that change it. The one source for every
 * control that shows it: the phone's pill, the collapsed sidebar's tile, the community rail and the game switch.
 */
export function useScopeControl() {
  const t = useTranslations();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const setOpen = useScopePillOpen((state) => state.setOpen);
  const picked = useScopePillOpen((state) => state.picked);
  const setPicked = useScopePillOpen((state) => state.setPicked);
  const gameBoundParams = useScopePillOpen((state) => state.gameBoundParams);
  const descriptors = useGameDescriptors();
  const fetchWorkspaces = useWorkspaceStore((s) => s.fetchWorkspaces);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const currentWorkspaceId = useWorkspaceStore((s) => s.currentWorkspaceId);
  const hostLockedWorkspaceId = useWorkspaceStore((s) => s.hostLockedWorkspaceId);
  const entityWorkspaceId = useWorkspaceStore((s) => s.entityWorkspaceId);
  const entityDiscipline = useWorkspaceStore((s) => s.entityDiscipline);
  const statsScope = useWorkspaceStore((s) => s.statsScope);
  const storedScope = useWorkspaceStore((s) => s.gameScope);
  const setCurrentWorkspace = useWorkspaceStore((s) => s.setCurrentWorkspace);
  const setStatsScope = useWorkspaceStore((s) => s.setStatsScope);

  const routeClass = pageClassOf(pathname);
  // An opened owner (a page, or an editor on a list page) fixes the game wherever the pill shows.
  const pageClass = routeClass !== "platform" && entityDiscipline !== null ? "owner" : routeClass;
  const scope = useGameScope({ pageClass, ownerGame: entityDiscipline });

  useEffect(() => {
    void fetchWorkspaces();
  }, [fetchWorkspaces]);

  const tenant = hostLockedWorkspaceId !== null;
  const pill: PillGame = scope.resolution?.pill ?? { kind: "hidden" };
  const enabledGames = (scope.games ?? []).filter((game) => game.enabled);
  const markOf = (code: string): MarkSource =>
    descriptors.get(code) ??
    scope.games?.find((game) => game.code === code) ?? {
      code,
      name: code,
      short_name: code,
      icon: null
    };
  const scopeGame =
    scope.resolution && scope.resolution.scope !== ALL_DISCIPLINES ? scope.resolution.scope : null;
  const checked = pill.kind === "game" ? pill.code : pill.kind === "all" ? null : scopeGame;
  const locked = pill.kind === "game" && pill.locked;
  const gamesDisabled = locked || pill.kind === "dimmed";

  const pageSlug = /^\/workspace\/([^/]+)/.exec(pathname)?.[1];
  const workspace =
    workspaces.find((item) => item.id === hostLockedWorkspaceId) ??
    (statsScope === "all" ? undefined : workspaces.find((item) => item.id === currentWorkspaceId));

  // An explicit game the new community does not run would narrow its page to nothing (spec §4.4).
  const dropUnplayedGame = (enabled: readonly string[]) => {
    const explicit = searchParams.get(DISCIPLINE_PARAM);
    if (!explicit || explicit === ALL_DISCIPLINES || enabled.includes(explicit)) return;
    const next = new URLSearchParams(searchParams.toString());
    next.delete(DISCIPLINE_PARAM);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };
  // A page about one object says the same whatever community is viewed: a pick there would change nothing in sight.
  const leavesPage = routeClass === "owner" || routeClass === "platform" || pageSlug !== undefined;
  // A scope write re-renders every scope reader — the whole page — in one blocking pass, and the control stays over
  // it. So the control paints the pick first and the store takes it on the next task.
  // ponytail: the page's own re-render still blocks right after the paint; memoize the heavy pages if that shows.
  const commit = (next: number | "all", apply: () => void) => {
    setPicked(next);
    setTimeout(() => {
      apply();
      setPicked(null);
      if (leavesPage) router.push("/");
      // The home feed renders on the server from the scope cookies.
      if (leavesPage || pathname === "/") router.refresh();
    });
  };

  return {
    tenant,
    routeClass,
    pageClass,
    workspaces,
    workspace,
    entityWorkspace:
      workspaces.find((item) => item.id === entityWorkspaceId) ??
      workspaces.find((item) => item.slug === pageSlug),
    /** The community shown as picked: the pending pick first, then the saved one; `undefined` is all of them. */
    pickedId: picked === null ? workspace?.id : picked === "all" ? undefined : picked,
    allPicked: picked === null ? !tenant && statsScope === "all" : picked === "all",
    pill,
    enabledGames,
    checked,
    locked,
    gamesDisabled,
    showsGame: pill.kind !== "hidden",
    gameLabel: checked ? markOf(checked).name : t("common.discipline.all"),
    /** The saved game when the viewed community does not run it. */
    outOfArea:
      !gamesDisabled &&
      storedScope !== ALL_DISCIPLINES &&
      scope.resolution?.scope === ALL_DISCIPLINES
        ? markOf(storedScope).name
        : null,
    markOf,
    pickAll: () => commit("all", () => setStatsScope("all")),
    pickWorkspace: (next: WorkspaceListItem) =>
      commit(next.id, () => {
        setCurrentWorkspace(next.id);
        setStatsScope("workspace");
        if (!leavesPage) dropUnplayedGame(next.disciplines_enabled);
      }),
    pickGame: (value: string) => {
      setOpen(false);
      setTimeout(() => {
        scope.selectScope(value, { dropParams: [...gameBoundParams] });
        if (pathname === "/") router.refresh();
      });
    }
  };
}

export type ScopeControl = ReturnType<typeof useScopeControl>;
