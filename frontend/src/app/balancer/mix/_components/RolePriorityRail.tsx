"use client";

import { useTranslations } from "next-intl";

import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { cn } from "@/lib/utils";
import type { CustomGamePlayer, CustomGamePlayerPatch } from "@/services/custom-game.service";

import { roleRefsOf, resolveRoleOrder, toggleRole, type MixOwner } from "../pickup-lineup";

/**
 * The roles a player can be seated in, in the order the host set them.
 *
 * Three facts in one rail, none of them a number: **which** roles the
 * balancer may use (a lit glyph vs a dimmed one), **which one comes first**
 * (leftmost position, "first choice" in the name), and **which selection
 * will fail** (the amber ring — a role switched on with no rank behind it,
 * which rejects the whole run server-side).
 *
 * The order is the balancer's stored priority (see `resolveRoleOrder`), so a
 * click here only ever turns a role on or off — reordering belongs to the
 * player sheet, which has room for a drag list. The roles are the mix owner's
 * game's own, so the rail is as wide as that game's role count.
 */
export function RolePriorityRail({
  row,
  label,
  owner,
  canWrite,
  onPatch
}: Readonly<{
  row: CustomGamePlayer;
  label: string;
  owner: MixOwner;
  canWrite: boolean;
  onPatch: (patch: CustomGamePlayerPatch) => void;
}>) {
  const t = useTranslations("mixes.lineup.rail");
  const slotLabel = useSlotLabel(owner.ontology);
  const order = resolveRoleOrder(row, owner.roles);
  // Off roles trail the selected ones in the game's declared order: an unselected role
  // has no priority, so placing them at all would imply one.
  const off = owner.roles.filter((role) => !order.includes(role));
  const dimension = owner.dimension;
  // League of Legends has five: at full size they leave no room for the name beside them.
  const many = owner.roles.length > 3;

  return (
    <div
      role="group"
      aria-label={t("label", { name: label })}
      className={cn("flex shrink-0 items-center justify-end", !many && "gap-0.5")}
    >
      {[...order, ...off].map((role) => {
        const position = order.indexOf(role);
        const isOn = position !== -1;
        const isPrimary = position === 0;
        const roleRank = row.ranks[role];
        const name = slotLabel(role);
        const state = isOn ? (isPrimary ? "first" : "also") : "off";
        const rank = roleRank == null ? "none" : String(roleRank);
        return (
          <IconTooltip
            key={role}
            control
            className="shrink-0"
            label={roleRank == null ? t("noRank", { role: name }) : t("points", { role: name, rank })}
            hint={t(`state.${state}`)}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={!canWrite || dimension == null}
              aria-pressed={isOn}
              aria-label={t("button", { role: name, name: label, state, rank })}
              onClick={() => {
                if (dimension != null) onPatch({ roles: roleRefsOf(toggleRole(order, role), dimension) });
              }}
              className={cn(
                // A dead glyph lets the click through to the row it sits in: a disabled button would swallow it.
                "transition-opacity disabled:pointer-events-none",
                many && "size-6",
                // A viewer still reads which roles are on: the dim marks "off", not "disabled".
                isOn ? "opacity-100 disabled:opacity-100" : "opacity-30 disabled:opacity-30",
                isOn && roleRank == null && "ring-1 ring-[color:color-mix(in_srgb,var(--aqt-amber)_70%,transparent)]"
              )}
            >
              <PlayerRoleIcon role={role} ontology={owner.ontology} size={many ? 16 : 18} decorative />
            </Button>
          </IconTooltip>
        );
      })}
    </div>
  );
}
