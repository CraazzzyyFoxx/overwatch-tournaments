"use client";

import { forwardRef, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { Check, Pencil, ShieldX, Shuffle, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Badge } from "@/components/ui/badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { TONE_CLASS } from "@craazzzyyfoxx/admin-kit/ui/tone";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/context-menu";
import { hasBlockingIssues, poolPlayerRoles } from "@/components/balancer/balancer-page-helpers";
import type { PlayerValidationIssue } from "@/components/balancer/workspace-helpers";
import { canonicalDisplay } from "@/lib/player";
import { roleTint, type RoleOntology } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type { AdminRegistration, BalancerPlayerRecord } from "@/types/balancer-admin.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { BalancerStatusContextMenuItems, BalancerStatusMenu, type StatusOptionGroups } from "./BalancerStatusMenu";
import { AdditionalHandleStrip, HandleContextMenuItems, HandleCopyButton } from "./HandleCopyControls";
import { IssueChip, issueChipKey, useIssueLabel, useIssueMessage } from "./IssueChip";

/** What a pool row and a triage card let the organizer do with their player. */
export type PoolPlayerActions = {
  player: BalancerPlayerRecord;
  registration: AdminRegistration | null;
  statusOptions?: StatusOptionGroups;
  actionsDisabled: boolean;
  /** Shows the player's card beside the teams. */
  onSelectPlayer?: (playerId: number | null) => void;
  /** Opens the editor of the player's roles and ranks. */
  onEditPlayer?: (playerId: number) => void;
  onSetPoolMembership?: (playerId: number, isInPool: boolean) => unknown;
  onSetBalancerStatus?: (playerId: number, balancerStatus: string) => unknown;
};

/**
 * Whether a click on a player's list item is on the player, not on a control of their own (`data-card-action`) and not
 * on an item of their right-click menu: that one is in a portal, but React bubbles its clicks to the list item.
 */
export function isPlayerPress({ target, currentTarget }: MouseEvent<HTMLElement>): boolean {
  // `Element`, not `HTMLElement`: a click on a button's icon has an `SVGElement` target.
  return target instanceof Element && currentTarget.contains(target) && !target.closest("[data-card-action]");
}

/** The right-click menu of a pool player, the same on a pool row and on a triage card. */
export function PoolPlayerContextMenu({
  player,
  registration,
  statusOptions,
  actionsDisabled,
  onEditPlayer,
  onSetPoolMembership,
  onSetBalancerStatus,
  menuItems,
  children
}: Readonly<
  Omit<PoolPlayerActions, "onSelectPlayer"> & {
    /** Items after the shared ones. */
    menuItems?: ReactNode;
    /** The row or card the menu belongs to; takes a ref and DOM props. */
    children: ReactElement;
  }
>) {
  const t = useTranslations("balancerTool.pool");

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuLabel>{t("playerActions")}</ContextMenuLabel>
        {onEditPlayer ? (
          <ContextMenuItem onClick={() => onEditPlayer(player.id)}>
            <Pencil className="h-4 w-4" />
            {t("card.editRanks")}
          </ContextMenuItem>
        ) : null}
        <HandleContextMenuItems handles={[player.identity, ...player.additional_handles]} />
        {onSetPoolMembership && player.is_in_pool ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={actionsDisabled} onClick={() => onSetPoolMembership(player.id, false)}>
              <ShieldX className="h-4 w-4" />
              {t("card.excludeTitle")}
            </ContextMenuItem>
          </>
        ) : null}
        <BalancerStatusContextMenuItems
          value={registration?.balancer_status}
          statusOptions={statusOptions}
          disabled={actionsDisabled}
          onChange={registration ? (status) => onSetBalancerStatus?.(player.id, status) : undefined}
        />
        {menuItems}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export type PoolPlayerCardProps = PoolPlayerActions & {
  issues: PlayerValidationIssue[];
  /** The tournament owner's role dictionary: role glyphs and tints. `null` while it loads. */
  ontology: RoleOntology | null;
  /** The owner game's grid the division crest resolves in. */
  divisionGrid: DivisionGrid;
  selected: boolean;
  /** `row` in the pool list, `card` on the triage board. */
  variant: "row" | "card";
  /** The control before the name: the bulk-selection toggle or the drag grip. */
  leading?: ReactNode;
  /** Items after the shared ones of the right-click menu. */
  menuItems?: ReactNode;
  className?: string;
  style?: CSSProperties;
};

/** A row's chip is its icon alone where the row (`@container/pool`) has no room for the word, which stays readable aloud. */
const ICON_CHIP = {
  narrow: { chip: "@max-[24.5rem]/pool:px-1.5", icon: "size-3 @min-[24.5rem]/pool:hidden", word: "@max-[24.5rem]/pool:sr-only" },
  tiny: { chip: "@max-[18rem]/pool:px-1.5", icon: "size-3 @min-[18rem]/pool:hidden", word: "@max-[18rem]/pool:sr-only" }
};

/** What a pool row says of its player in one line: ready or what is wrong, flex, and the largest rank difference. */
function RowChips({
  player,
  issues,
  isReady,
  isBlocked,
  onEditPlayer
}: Readonly<Pick<PoolPlayerCardProps, "player" | "issues" | "onEditPlayer"> & { isReady: boolean; isBlocked: boolean }>) {
  const t = useTranslations("balancerTool.pool");
  const tCommon = useTranslations("common");
  const issueLabel = useIssueLabel();
  const issueMessage = useIssueMessage();
  const deltas = issues.filter((issue) => issue.code === "rank_delta_warning");
  const others = issues.filter((issue) => issue.code !== "rank_delta_warning");
  const hasDelta = deltas.length > 0;
  const isShared = player.is_flex || hasDelta;
  const ready = ICON_CHIP[isShared ? "narrow" : "tiny"];
  const wrong = others.length > 0 && (
    <>
      <TriangleAlert aria-hidden />
      <span className="truncate @max-[18rem]/pool:sr-only">{issueLabel(others[0]!)}</span>
    </>
  );

  return (
    <span className="flex min-w-0 items-center gap-1">
      {isReady ? (
        <Badge
          tone="success"
          shape="pill"
          size="sm"
          voice="label"
          title={t("card.ready")}
          className={cn("shrink-0", ready.chip, isShared && "@max-[18rem]/pool:hidden")}
        >
          <Check aria-hidden className={ready.icon} />
          <span className={ready.word}>{t("card.ready")}</span>
        </Badge>
      ) : null}
      {wrong && player.is_in_pool && isBlocked && onEditPlayer ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-card-action
          title={others.map(issueMessage).join(" | ")}
          aria-label={t("list.fixNamed", { name: player.identity })}
          onClick={() => onEditPlayer(player.id)}
          className={cn(TONE_CLASS.danger, "min-w-6 shrink rounded-full")}
        >
          {wrong}
        </Button>
      ) : wrong ? (
        <Badge tone="warning" shape="pill" title={others.map(issueMessage).join(" | ")} className="min-w-6 [&_svg]:size-3">
          {wrong}
        </Badge>
      ) : null}
      {player.is_flex ? (
        <Badge
          hue="var(--aqt-flex)"
          shape="pill"
          size="sm"
          voice="label"
          title={tCommon("roles.flex")}
          className={cn("shrink-0", ICON_CHIP.narrow.chip, hasDelta && "@max-[18rem]/pool:hidden")}
        >
          <Shuffle aria-hidden className={ICON_CHIP.narrow.icon} />
          <span className={ICON_CHIP.narrow.word}>{tCommon("roles.flex")}</span>
        </Badge>
      ) : null}
      {hasDelta ? (
        <Badge tone="warning" shape="pill" title={deltas.map(issueMessage).join(" | ")} className="shrink-0 px-1.5 tabular-nums">
          {`Δ${Math.max(...deltas.map((issue) => issue.delta))}`}
        </Badge>
      ) : null}
    </span>
  );
}

/**
 * One pool player, in the pool list and on the triage board: handle, division crest and top rank, ranked-role glyphs,
 * the balancer status menu, the copy and exclude actions, Flex / Ready / issue chips and alt handles.
 *
 * A row is two lines at every panel width: the name shares the first with the alt accounts and the rank, everything
 * else is on the second, where chips fold to icons and the status is cut before anything wraps.
 *
 * Subtrees marked `data-card-action` keep their own clicks: the list item around the card opens the player on any
 * other click.
 */
export const PoolPlayerCard = forwardRef<HTMLDivElement, PoolPlayerCardProps>(function PoolPlayerCard(
  {
    issues,
    ontology,
    divisionGrid,
    selected,
    variant,
    leading,
    menuItems,
    className,
    style,
    onSelectPlayer,
    ...actions
  },
  ref
) {
  const {
    player,
    registration,
    statusOptions,
    actionsDisabled,
    onEditPlayer,
    onSetPoolMembership,
    onSetBalancerStatus
  } = actions;
  const t = useTranslations("balancerTool.pool");
  const tCommon = useTranslations("common");
  const issueMessage = useIssueMessage();
  const isBlocked = hasBlockingIssues(issues);
  // The Ready lane's rule: an advisory rank-delta warning does not block it.
  const isReady = player.is_in_pool && !isBlocked;
  const isCard = variant === "card";
  const { rankedRoles, primary } = poolPlayerRoles(player);

  const roles =
    rankedRoles.length > 0 ? (
      <span className="flex shrink-0 items-center gap-1">
        {rankedRoles.map((roleCode) => (
          <PlayerRoleIcon key={roleCode} role={roleCode} ontology={ontology} size={15} />
        ))}
      </span>
    ) : (
      <span className="shrink-0 text-label text-[color:var(--aqt-fg-dim)]">{t("noRoles")}</span>
    );
  const statusMenu = (
    <BalancerStatusMenu
      size="compact"
      value={registration?.balancer_status}
      statusOptions={statusOptions}
      disabled={actionsDisabled}
      onChange={registration ? (status) => onSetBalancerStatus?.(player.id, status) : undefined}
    />
  );
  const handleActions = (
    <>
      <HandleCopyButton handle={player.identity} className={cn(!isCard && "shrink-0 @max-[18rem]/pool:hidden")} />
      {/* Exclude only: an excluded player comes back through a balancer status change. */}
      {player.is_in_pool ? (
        <Button
          type="button"
          variant="outline"
          size={isCard ? "xs" : "icon-sm"}
          disabled={actionsDisabled || !onSetPoolMembership}
          aria-label={t("card.excludeLabel", { name: player.identity })}
          title={t("card.excludeTitle")}
          onClick={() => onSetPoolMembership?.(player.id, false)}
        >
          <ShieldX aria-hidden="true" />
          {isCard ? t("card.exclude") : null}
        </Button>
      ) : null}
    </>
  );

  return (
    <PoolPlayerContextMenu {...actions} menuItems={menuItems}>
      <Card
        ref={ref}
        style={style}
        data-player-id={player.id}
        title={issues.map(issueMessage).join(" | ") || player.identity}
        className={cn(
          "cursor-pointer transition-colors",
          isCard
            ? "p-2.5"
            : "rounded-lg border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-1)] px-2.5 py-1.75 hover:border-[color:var(--aqt-border-2)] hover:bg-[color:var(--aqt-overlay-3)]",
          selected && "border-primary/45 bg-primary/[0.08]",
          className
        )}
      >
        <div className="flex items-start gap-2">
          {leading}
          <div className="min-w-0 flex-1">
            <div className="flex min-h-7 items-center gap-2">
              {isCard ? roles : null}
              <Button
                type="button"
                variant="link"
                size="inline"
                data-card-action
                aria-current={selected ? "true" : undefined}
                onClick={() => onSelectPlayer?.(player.id)}
                title={t("open", { name: player.identity })}
                className="min-w-0 shrink justify-start overflow-hidden"
              >
                <PersonLabel
                  display={canonicalDisplay(player.identity)}
                  showCanonical
                  className="text-caption font-medium text-[color:var(--aqt-fg)]"
                  tagClassName="text-label"
                />
              </Button>
              {isCard ? null : <AdditionalHandleStrip compact additionalHandles={player.additional_handles} />}
              <span className="ml-auto flex shrink-0 items-center gap-1.25">
                <RankCrest division={primary?.division_number ?? null} grid={divisionGrid} size={20} />
                {primary?.rank_value != null ? (
                  <span
                    className="min-w-[4ch] text-right text-caption font-semibold tabular-nums"
                    style={{ color: roleTint(ontology, primary.role) }}
                  >
                    {primary.rank_value}
                  </span>
                ) : (
                  <span className="text-label text-[color:var(--aqt-fg-dim)]">-</span>
                )}
              </span>
            </div>

            {isCard ? null : (
              // Narrow, the line starts under the selection toggle: 36px more for it.
              <div className="mt-1 flex items-center gap-1.5 @max-[21rem]/pool:-ml-9">
                {roles}
                <RowChips
                  player={player}
                  issues={issues}
                  isReady={isReady}
                  isBlocked={isBlocked}
                  onEditPlayer={onEditPlayer}
                />
                <span className="ml-auto flex min-w-0 items-center justify-end gap-1" data-card-action>
                  {statusMenu}
                  {handleActions}
                </span>
              </div>
            )}

            {isCard && (player.is_flex || isReady || issues.length > 0 || player.additional_handles.length > 0) ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {player.is_flex ? (
                  <Badge hue="var(--aqt-flex)" shape="pill" size="sm" voice="label">
                    {tCommon("roles.flex")}
                  </Badge>
                ) : null}
                {isReady ? (
                  <Badge tone="success" shape="pill" size="sm" voice="label">
                    {t("card.ready")}
                  </Badge>
                ) : null}
                {issues.map((issue) => (
                  <IssueChip
                    key={`${player.id}-${issueChipKey(issue)}`}
                    issue={issue}
                    divisionGrid={divisionGrid}
                    ontology={ontology}
                  />
                ))}
                <AdditionalHandleStrip additionalHandles={player.additional_handles} />
                {player.is_in_pool && isBlocked && onEditPlayer ? (
                  <Button
                    type="button"
                    variant="link"
                    size="inline"
                    data-card-action
                    aria-label={t("list.fixNamed", { name: player.identity })}
                    onClick={() => onEditPlayer(player.id)}
                    className="ml-auto text-label"
                  >
                    {t("list.fix")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {isCard ? (
          <div className="mt-2 flex items-center justify-between gap-2" data-card-action>
            {statusMenu}
            <div className="flex items-center gap-1">{handleActions}</div>
          </div>
        ) : null}
      </Card>
    </PoolPlayerContextMenu>
  );
});
