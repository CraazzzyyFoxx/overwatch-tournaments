"use client";

import { useTranslations } from "next-intl";

import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { tint } from "@/lib/colors";
import type { TeamView } from "@/lib/draft/room-model";
import { roleTint, showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import { OPEN_SLOT_CODE, type SlotCode } from "@/lib/roster/shape";

/** The colour a slot is drawn in: its role's presentation colour, or the open slot's own. */
export const slotColor = (ontology: RoleOntology | null, code: SlotCode) =>
  code === OPEN_SLOT_CODE ? "var(--aqt-flex)" : roleTint(ontology, code);

/**
 * A team's seats at a glance: a filled socket is taken, an outlined one is what the team still needs. They share the
 * width they are given and stop at `size`.
 */
export function TeamSockets({
  view,
  ontology,
  size = 26
}: Readonly<{ view: TeamView; ontology: RoleOntology | null; size?: number }>) {
  const t = useTranslations("draftRedesign");
  const slotLabel = useSlotLabel(ontology);
  const named = showsRoles(ontology);
  return (
    <ul className={size > 20 ? "flex gap-1" : "flex gap-0.5"}>
      {view.cells.map((cell, index) => {
        const color = slotColor(ontology, cell.code);
        const title = cell.player
          ? cell.player.display.name
          : named
            ? t("teams.cell.open", { role: slotLabel(cell.code) })
            : t("teams.cell.openSeat");
        return (
          <li
            key={cell.player?.id ?? `open-${index}`}
            title={title}
            className="relative grid aspect-square min-w-0 flex-1 place-items-center overflow-hidden rounded-md"
            style={{
              maxWidth: size,
              background: cell.player ? tint(color, 26) : undefined,
              boxShadow: cell.player ? undefined : `inset 0 0 0 1px ${tint(color, 50)}`
            }}
          >
            {named ? (
              <span className={cell.player ? "flex" : "flex opacity-60"}>
                <PlayerRoleIcon
                  role={cell.code === OPEN_SLOT_CODE ? null : cell.code}
                  ontology={ontology}
                  size={Math.round(size * 0.58)}
                  color={color}
                  decorative
                />
              </span>
            ) : null}
            <span className="sr-only">{title}</span>
          </li>
        );
      })}
    </ul>
  );
}
