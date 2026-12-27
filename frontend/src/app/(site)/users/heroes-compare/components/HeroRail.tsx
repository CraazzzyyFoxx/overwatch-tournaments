"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import { characterClassOf, classRank } from "@/components/pick-ban/pick-ban-model";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { useRoleName } from "@/hooks/useRoleName";
import { findRole, ratedDimension } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { DisciplineMetadata } from "@/types/discipline.types";

/** A roster this long or shorter fits the rail; a longer one (League of Legends) keeps the searchable picker. */
export const RAIL_MAX_CHARACTERS = 60;

/**
 * The browsed game's characters, one class at a time: the class (in the game's declared order; a rated role wears its
 * glyph and name), then its portraits in one line that scrolls sideways where they do not fit. It opens on the class
 * of the board's character, and one click picks another.
 */
export default function HeroRail({
  heroes,
  selectedId,
  ontology,
  onSelect
}: Readonly<{
  heroes: readonly CatalogEntityRead[];
  selectedId: number | undefined;
  /** Class order and role glyphs; until it loads the classes read their bare codes. */
  ontology: DisciplineMetadata | undefined;
  onSelect: (id: number) => void;
}>) {
  const t = useTranslations();
  const nameOf = useRoleName();
  const strip = useRef<HTMLDivElement>(null);
  // The class the reader looks through; picking a character ends it, for the rail then follows the pick.
  const [browsed, setBrowsed] = useState<{ selectedId: number | undefined; group: string } | null>(null);

  // A character without a class goes under "".
  const byClass = new Map<string, CatalogEntityRead[]>();
  for (const hero of heroes) {
    const group = characterClassOf(hero) ?? "";
    byClass.set(group, [...(byClass.get(group) ?? []), hero]);
  }
  const declared = ontology?.discipline.character_classes ?? [];
  const groups = [...byClass.keys()].sort(
    (left, right) => classRank(left || null, declared) - classRank(right || null, declared) || left.localeCompare(right)
  );
  const own = heroes.find((hero) => hero.id === selectedId);
  const group =
    browsed && browsed.selectedId === selectedId && byClass.has(browsed.group)
      ? browsed.group
      : own
        ? (characterClassOf(own) ?? "")
        : groups[0];
  const dimension = ontology ? (ratedDimension(ontology)?.code ?? null) : null;

  // The picked portrait may lie past the strip's edge (the last of a long class).
  useEffect(() => {
    const box = strip.current;
    const picked = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!box || !picked) return;
    const end = picked.offsetLeft + picked.offsetWidth;
    if (picked.offsetLeft < box.scrollLeft || end > box.scrollLeft + box.clientWidth) {
      box.scrollLeft = picked.offsetLeft - (box.clientWidth - picked.offsetWidth) / 2;
    }
    // `dimension`: the classes get their names with the metadata, and their width decides the strip's.
  }, [group, selectedId, dimension]);

  return (
    <section
      aria-label={t("users.heroesCompare.rail.label")}
      className="flex min-w-0 flex-col gap-2.5 md:flex-row md:items-center md:gap-3.5"
    >
      {groups.length > 1 ? (
        <ToggleGroup
          variant="pill"
          size="sm"
          value={group}
          onValueChange={(next) => setBrowsed({ selectedId, group: next })}
          aria-label={t("users.heroesCompare.rail.classes")}
          className="shrink-0"
        >
          {groups.map((code) => {
            const role = ontology && dimension && code ? findRole(ontology, { dimension, role: code }) : null;
            return (
              <ToggleGroupItem key={code} value={code} className="max-md:flex-1">
                {role && dimension ? (
                  <PlayerRoleIcon role={{ dimension, role: code }} ontology={ontology} size={16} decorative />
                ) : null}
                {role ? nameOf(role) : code || t("users.heroesCompare.rail.noClass")}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      ) : null}
      <div
        ref={strip}
        className="scroll-more relative flex min-w-0 gap-1 overflow-x-auto p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {byClass.get(group)?.map((hero) => {
          const selected = hero.id === selectedId;
          return (
            <Button
              key={hero.id}
              variant="ghost"
              size="inline"
              aria-pressed={selected}
              aria-label={hero.name}
              title={hero.name}
              onClick={() => onSelect(hero.id)}
              className={cn(
                "shrink-0 rounded-[9px] p-px focus-visible:ring-2 focus-visible:ring-[color:var(--aqt-teal)]",
                selected && "ring-2 ring-[color:var(--aqt-teal)]"
              )}
            >
              <CatalogEntityImage entity={hero} size={40} rounded="lg" decorative />
            </Button>
          );
        })}
      </div>
    </section>
  );
}
