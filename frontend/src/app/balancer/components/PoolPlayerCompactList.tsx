"use client";

import { memo, useRef, type MouseEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, ShieldX } from "lucide-react";
import { useTranslations } from "next-intl";

import { EmptyNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { ContextMenuItem, ContextMenuSeparator } from "@craazzzyyfoxx/admin-kit/ui/context-menu";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { hasBlockingIssues, poolPlayerRoles } from "@/components/balancer/balancer-page-helpers";
import type { PlayerValidationIssue } from "@/components/balancer/workspace-helpers";
import { canonicalDisplay } from "@/lib/player";
import { roleTint, type RoleOntology } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type { AdminRegistration, BalancerPlayerRecord } from "@/types/balancer-admin.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { BalancerStatusMenu } from "./BalancerStatusMenu";
import { useIssueLabel, useIssueMessage } from "./IssueChip";
import { PoolPlayerContextMenu, type PoolPlayerActions } from "./PoolPlayerCard";

type PoolPlayerCompactListProps = Omit<PoolPlayerActions, "player" | "registration" | "actionsDisabled"> & {
  playerStates: Array<{
    player: BalancerPlayerRecord;
    issues: PlayerValidationIssue[];
  }>;
  /** The tournament owner's role dictionary: role names, glyphs and tints. `null` while it loads. */
  ontology: RoleOntology | null;
  /** The owner game's grid the rows' division crests resolve in. */
  divisionGrid: DivisionGrid;
  registrationsById?: Map<number, AdminRegistration>;
  selectedPlayerId?: number | null;
  selectedBulkIds?: ReadonlySet<number>;
  onToggleBulkSelection?: (playerId: number) => void;
  actionsDisabled?: boolean;
  emptyTitle: string;
  emptyDescription: string;
};

/** Every row is the same two lines, whatever it has to say. */
const ESTIMATED_ROW_HEIGHT = 52;
/** Seed used until the ResizeObserver reports the real scroller height. */
const INITIAL_VIEWPORT_HEIGHT = 800;
const ROW_GAP = 2;
/** Below this a plain list is cheaper than measuring every row; matches the pool sizes we see. */
const VIRTUALIZATION_THRESHOLD = 50;

type PoolPlayerRowProps = PoolPlayerActions & {
  issues: PlayerValidationIssue[];
  ontology: RoleOntology | null;
  divisionGrid: DivisionGrid;
  selected: boolean;
  isBulkSelected: boolean;
  onToggleBulkSelection?: (playerId: number) => void;
};

/**
 * One pool player in two lines: who and how strong, then the roles and the one thing that needs the organizer. A ready
 * player says nothing about being ready, and the rest (every issue in full, alt accounts, the status) is on the
 * player's card, so the name keeps its room in a 260px panel.
 *
 * Memoized so a keystroke in the pool search only re-renders the rows whose data changed.
 * Each row mounts a Radix context menu, which is why the list is also virtualized — 200 pooled
 * players would otherwise cost ~500ms per filter change.
 */
const PoolPlayerRow = memo(function PoolPlayerRow({
  issues,
  ontology,
  divisionGrid,
  selected,
  isBulkSelected,
  onToggleBulkSelection,
  onSelectPlayer,
  ...actions
}: PoolPlayerRowProps) {
  const { player, registration, statusOptions, actionsDisabled, onEditPlayer, onSetPoolMembership, onSetBalancerStatus } =
    actions;
  const t = useTranslations("balancerTool.pool");
  const tCommon = useTranslations("common");
  const issueLabel = useIssueLabel();
  const issueMessage = useIssueMessage();
  const { rankedRoles, declaredRoles, primary } = poolPlayerRoles(player);
  // A status given by hand is worth reading on the row; "ready" and "incomplete" are computed and the row shows why.
  const status = registration && !registration.balancer_status_meta.is_builtin ? registration.balancer_status_meta.name : null;
  const [issue] = issues;
  const note = !issue ? status : issue.code === "status_blocks_ready" && status ? status : issueLabel(issue);

  return (
    <PoolPlayerContextMenu
      {...actions}
      menuItems={
        onToggleBulkSelection ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => onToggleBulkSelection(player.id)}>
              <Check className="h-4 w-4" />
              {isBulkSelected ? t("list.removeFromSelection") : t("list.addToSelection")}
            </ContextMenuItem>
          </>
        ) : null
      }
    >
      <div
        data-player-id={player.id}
        className={cn(
          "flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 transition-colors",
          selected ? "bg-[color:var(--aqt-overlay-3)]" : "hover:bg-[color:var(--aqt-overlay-2)]"
        )}
      >
        <span data-card-action className="flex size-6 shrink-0 items-center justify-center">
          <Checkbox
            checked={isBulkSelected}
            onCheckedChange={() => onToggleBulkSelection?.(player.id)}
            aria-label={t("list.select", { name: player.identity })}
          />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="link"
              size="inline"
              data-card-action
              aria-current={selected ? "true" : undefined}
              onClick={() => onSelectPlayer?.(player.id)}
              title={t("open", { name: player.identity })}
              className="min-w-0 flex-1 shrink justify-start overflow-hidden"
            >
              <PersonLabel
                display={canonicalDisplay(player.identity)}
                showCanonical
                className="text-caption font-medium text-[color:var(--aqt-fg)]"
                tagClassName="text-label"
              />
            </Button>
            {primary?.rank_value != null ? (
              <span className="flex shrink-0 items-center gap-1.5">
                <RankCrest division={primary.division_number} grid={divisionGrid} size={18} />
                <span
                  className="min-w-8 text-right text-caption font-semibold tabular-nums"
                  style={{ color: roleTint(ontology, primary.role) }}
                >
                  {primary.rank_value}
                </span>
              </span>
            ) : null}
          </div>

          <div className="flex h-6 items-center gap-2 text-label text-[color:var(--aqt-fg-dim)]">
            {declaredRoles.length > 0 ? (
              <span className="flex shrink-0 items-center gap-1">
                {declaredRoles.map((role) => (
                  <span key={role} className={cn("inline-flex", !rankedRoles.includes(role) && "opacity-40")}>
                    <PlayerRoleIcon role={role} ontology={ontology} size={14} />
                  </span>
                ))}
              </span>
            ) : null}
            {player.is_flex ? <span className="shrink-0">{tCommon("roles.flex")}</span> : null}
            <span className="flex min-w-0 flex-1 items-center gap-1">
              {note ? (
                <span
                  className={cn("truncate", issue && TONE_TEXT.warning)}
                  title={issues.length > 0 ? issues.map(issueMessage).join("\n") : note}
                >
                  {note}
                </span>
              ) : null}
              {issues.length > 1 ? (
                <span className={cn("shrink-0 tabular-nums", TONE_TEXT.warning)}>+{issues.length - 1}</span>
              ) : null}
            </span>
            <span data-card-action className="flex shrink-0 items-center gap-1">
              {player.is_in_pool ? (
                <>
                  {hasBlockingIssues(issues) && onEditPlayer ? (
                    <Button
                      type="button"
                      variant="link"
                      size="inline"
                      aria-label={t("list.fixNamed", { name: player.identity })}
                      onClick={() => onEditPlayer(player.id)}
                    >
                      {t("list.fix")}
                    </Button>
                  ) : null}
                  {/* Exclude only: an excluded player comes back through a balancer status change. */}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={actionsDisabled || !onSetPoolMembership}
                    aria-label={t("card.excludeLabel", { name: player.identity })}
                    title={t("card.excludeTitle")}
                    onClick={() => onSetPoolMembership?.(player.id, false)}
                  >
                    <ShieldX aria-hidden />
                  </Button>
                </>
              ) : (
                <BalancerStatusMenu
                  size="compact"
                  value={registration?.balancer_status}
                  statusOptions={statusOptions}
                  disabled={actionsDisabled}
                  onChange={registration ? (next) => onSetBalancerStatus?.(player.id, next) : undefined}
                />
              )}
            </span>
          </div>
        </div>
      </div>
    </PoolPlayerContextMenu>
  );
});

export function PoolPlayerCompactList({
  playerStates,
  ontology,
  divisionGrid,
  registrationsById,
  selectedPlayerId,
  selectedBulkIds,
  onToggleBulkSelection,
  actionsDisabled = false,
  emptyTitle,
  emptyDescription,
  ...actions
}: Readonly<PoolPlayerCompactListProps>) {
  const t = useTranslations("balancerTool.pool.list");
  const scrollRef = useRef<HTMLDivElement>(null);
  const shouldVirtualize = playerStates.length > VIRTUALIZATION_THRESHOLD;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? playerStates.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 6,
    gap: ROW_GAP,
    // Without a seed the first render measures 0px and paints an empty list for a frame.
    initialRect: { width: 0, height: INITIAL_VIEWPORT_HEIGHT },
  });

  if (playerStates.length === 0) {
    return (
      <EmptyNote title={emptyTitle} className="flex-1 justify-center">
        {emptyDescription}
      </EmptyNote>
    );
  }

  const row = (index: number) => {
    const { player, issues } = playerStates[index];

    return (
      <PoolPlayerRow
        {...actions}
        player={player}
        issues={issues}
        ontology={ontology}
        divisionGrid={divisionGrid}
        registration={registrationsById?.get(player.id) ?? null}
        selected={player.id === selectedPlayerId}
        isBulkSelected={selectedBulkIds?.has(player.id) ?? false}
        onToggleBulkSelection={onToggleBulkSelection}
        actionsDisabled={actionsDisabled}
      />
    );
  };

  // One click on a row shows the player's card. The handler sits on the `<li>`
  // rather than the row's own `div` — `onClick` on a non-interactive `div` is
  // what the design gate rejects — and subtrees marked `data-card-action`
  // (bulk select, status menu, exclude) keep their own clicks. The check
  // is `Element`, not `HTMLElement`: a click landing on a button's SVG icon
  // has an `SVGElement` target and would otherwise fall through to here.
  const openRow = (index: number) => (event: MouseEvent<HTMLLIElement>) => {
    if (event.target instanceof Element && event.target.closest("[data-card-action]")) {
      return;
    }
    actions.onSelectPlayer?.(playerStates[index].player.id);
  };

  return (
    // Below `lg` the pool stands over the teams in a page that scrolls, and `flex-1` alone would
    // resolve to the full virtual height. Under half the screen keeps it its own scroll region
    // with the page still there to grab around it, and the teams a short scroll away.
    <div
      ref={scrollRef}
      className="min-h-0 max-h-[45svh] flex-1 overflow-y-auto overflow-x-hidden pr-1 lg:max-h-none"
    >
      {shouldVirtualize ? (
        <ul
          aria-label={t("label")}
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => (
            <li
              key={playerStates[virtualRow.index].player.id}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
              onClick={openRow(virtualRow.index)}
            >
              {row(virtualRow.index)}
            </li>
          ))}
        </ul>
      ) : (
        <ul aria-label={t("label")} className="space-y-0.5">
          {playerStates.map((state, index) => (
            <li key={state.player.id} onClick={openRow(index)}>
              {row(index)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
