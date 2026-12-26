"use client";

import { forwardRef, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { Pencil, ShieldX } from "lucide-react";
import { useTranslations } from "next-intl";

import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Badge } from "@/components/ui/badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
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

import {
  BalancerStatusContextMenuItems,
  BalancerStatusMenu,
  type StatusOptionGroups
} from "./BalancerStatusMenu";
import {
  AdditionalHandleStrip,
  HandleContextMenuItems,
  HandleCopyButton
} from "./HandleCopyControls";
import { IssueChip, issueChipKey, useIssueMessage } from "./IssueChip";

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

type PoolPlayerCardProps = PoolPlayerActions & {
  issues: PlayerValidationIssue[];
  /** The tournament owner's role dictionary: role glyphs and tints. `null` while it loads. */
  ontology: RoleOntology | null;
  /** The owner game's grid the division crest resolves in. */
  divisionGrid: DivisionGrid;
  selected: boolean;
  /** The control before the name: the drag grip. */
  leading?: ReactNode;
  className?: string;
  style?: CSSProperties;
};

/**
 * One player on the triage board: ranked-role glyphs, handle, division crest and top rank, Flex / Ready / issue chips,
 * alt handles, the balancer status menu, the copy and exclude actions, and the right-click menu.
 *
 * Subtrees marked `data-card-action` keep their own clicks: the list item around the card opens the player on any
 * other click.
 */
export const PoolPlayerCard = forwardRef<HTMLDivElement, PoolPlayerCardProps>(function PoolPlayerCard(
  { issues, ontology, divisionGrid, selected, leading, className, style, onSelectPlayer, ...actions },
  ref
) {
  const { player, registration, statusOptions, actionsDisabled, onSetPoolMembership, onSetBalancerStatus } = actions;
  const t = useTranslations("balancerTool.pool");
  const tCommon = useTranslations("common");
  const issueMessage = useIssueMessage();
  // The Ready lane's rule: an advisory rank-delta warning does not block it.
  const isReady = player.is_in_pool && !hasBlockingIssues(issues);
  const { rankedRoles, primary } = poolPlayerRoles(player);

  return (
    <PoolPlayerContextMenu {...actions}>
      <Card
        ref={ref}
        style={style}
        title={issues.map(issueMessage).join(" | ") || player.identity}
        className={cn("cursor-pointer p-2.5 transition-colors", selected && "border-primary/45 bg-primary/[0.08]", className)}
      >
        <div className="flex items-start gap-2">
          {leading}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {rankedRoles.length > 0 ? (
                  <span className="flex shrink-0 items-center gap-1">
                    {rankedRoles.map((roleCode) => (
                      <PlayerRoleIcon key={roleCode} role={roleCode} ontology={ontology} size={15} />
                    ))}
                  </span>
                ) : (
                  <span className="shrink-0 text-label text-[color:var(--aqt-fg-dim)]">{t("noRoles")}</span>
                )}
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  data-card-action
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
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <RankCrest division={primary?.division_number ?? null} grid={divisionGrid} size={20} />
                {primary?.rank_value != null ? (
                  <span
                    className="min-w-10 text-right text-caption font-semibold tabular-nums"
                    style={{ color: roleTint(ontology, primary.role) }}
                  >
                    {primary.rank_value}
                  </span>
                ) : null}
              </div>
            </div>

            {player.is_flex || isReady || issues.length > 0 || player.additional_handles.length > 0 ? (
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
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-2 flex items-center justify-between gap-2" data-card-action>
          <BalancerStatusMenu
            value={registration?.balancer_status}
            statusOptions={statusOptions}
            disabled={actionsDisabled}
            onChange={registration ? (status) => onSetBalancerStatus?.(player.id, status) : undefined}
          />
          <div className="flex items-center gap-1">
            <HandleCopyButton handle={player.identity} />
            {/* Exclude only: an excluded player comes back through a balancer status change. */}
            {player.is_in_pool ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={actionsDisabled || !onSetPoolMembership}
                aria-label={t("card.excludeLabel", { name: player.identity })}
                title={t("card.excludeTitle")}
                onClick={() => onSetPoolMembership?.(player.id, false)}
              >
                <ShieldX aria-hidden="true" />
                {t("card.exclude")}
              </Button>
            ) : null}
          </div>
        </div>
      </Card>
    </PoolPlayerContextMenu>
  );
});
