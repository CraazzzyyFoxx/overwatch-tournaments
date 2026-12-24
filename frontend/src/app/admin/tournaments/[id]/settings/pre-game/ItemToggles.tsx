"use client";

import { useId, useMemo } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import { PickBanItemThumb } from "@/components/pick-ban/PickBanItemThumb";
import { useRoleCodeName } from "@/hooks/useRoleName";
import type { PickBanKind } from "@/types/tournament.types";

/** One map or hero of the game's catalog. */
export interface CatalogueItem {
  id: number;
  name: string;
  /** A map's mode by name, a hero's class by code: what the tiles are grouped by. */
  group: string | null;
  imageSrc: string | null;
}

/** The catalog by group, in the order the catalog lists the groups; a group with no name comes last. */
function byGroup(
  items: readonly CatalogueItem[]
): { name: string | null; items: CatalogueItem[] }[] {
  const groups = new Map<string | null, CatalogueItem[]>();
  for (const item of items) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
  return [...groups]
    .map(([name, inGroup]) => ({ name, items: inGroup }))
    .sort((left, right) => Number(left.name == null) - Number(right.name == null));
}

/**
 * Maps or heroes as pressable tiles, a line per mode or role. `wholeGroups` adds a checkbox to each line, for a pool
 * that is usually "all of Control" rather than three maps of it.
 */
export function ItemToggles({
  kind,
  items,
  chosen,
  wholeGroups = false,
  onChange
}: Readonly<{
  kind: PickBanKind;
  items: readonly CatalogueItem[];
  chosen: readonly number[];
  wholeGroups?: boolean;
  onChange: (chosen: number[]) => void;
}>) {
  const t = useTranslations("pickBan.admin.items");
  const roleName = useRoleCodeName();
  const ids = useId();
  const groups = useMemo(() => byGroup(items), [items]);
  const picked = useMemo(() => new Set(chosen), [chosen]);

  return (
    <div className="flex flex-col gap-3">
      {groups.map((group, index) => {
        const inGroup = group.items.filter((item) => picked.has(item.id)).length;
        const name =
          group.name == null
            ? t(groups.length > 1 ? "ungrouped" : "all")
            : kind === CHARACTER_PICK_BAN_KIND
              ? roleName(group.name)
              : group.name;
        const id = `${ids}-${index}`;
        return (
          <div
            key={group.name ?? ""}
            role="group"
            aria-label={name}
            className="grid gap-x-4 gap-y-1.5 @xl:grid-cols-[8.5rem_minmax(0,1fr)]"
          >
            {wholeGroups ? (
              <div className="flex min-h-8 items-center gap-2 self-start">
                <Checkbox
                  id={id}
                  checked={
                    inGroup === group.items.length ? true : inGroup > 0 ? "indeterminate" : false
                  }
                  onCheckedChange={(checked) => {
                    const rest = chosen.filter(
                      (one) => !group.items.some((item) => item.id === one)
                    );
                    onChange(
                      checked === true ? [...rest, ...group.items.map((item) => item.id)] : rest
                    );
                  }}
                />
                <Label htmlFor={id}>{name}</Label>
              </div>
            ) : groups.length > 1 ? (
              <p className="flex min-h-8 items-center self-start text-caption text-[color:var(--aqt-fg-muted)]">
                {name}
              </p>
            ) : null}
            <div className="flex min-w-0 flex-wrap gap-1.5">
              {group.items.map((item) => {
                const on = picked.has(item.id);
                return (
                  <Button
                    key={item.id}
                    type="button"
                    size="sm"
                    variant={on ? "accent" : "outline"}
                    aria-pressed={on}
                    onClick={() =>
                      onChange(on ? chosen.filter((one) => one !== item.id) : [...chosen, item.id])
                    }
                  >
                    <PickBanItemThumb
                      kind={kind}
                      item={{ name: item.name, image_path: item.imageSrc }}
                      name={item.name}
                      size={20}
                    />
                    {item.name}
                  </Button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
