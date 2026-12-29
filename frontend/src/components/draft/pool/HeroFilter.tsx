"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";

import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Combobox, ComboboxCheck } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { CommandGroup, CommandItem } from "@craazzzyyfoxx/admin-kit/ui/command";
import { allPlayerHeroes } from "@/lib/draft/workspace-model";
import { getHeroIconUrl } from "@/lib/player";
import type { DraftPlayer } from "@/types/draft.types";

/** Narrows a list of players to whoever plays one of the chosen heroes. Absent where nobody named any. */
export function HeroFilter({
  players,
  selected,
  onChange
}: Readonly<{
  players: readonly DraftPlayer[];
  selected: ReadonlySet<string>;
  onChange: (heroes: ReadonlySet<string>) => void;
}>) {
  const t = useTranslations("draftRedesign");
  const options = useMemo(() => {
    const seen = new Map<string, string | null>();
    for (const player of players) {
      for (const hero of allPlayerHeroes(player)) {
        if (!seen.has(hero.slug)) seen.set(hero.slug, hero.imagePath);
      }
    }
    return [...seen]
      .map(([slug, imagePath]) => ({ slug, imagePath }))
      .sort((left, right) => left.slug.localeCompare(right.slug));
  }, [players]);
  if (options.length === 0) return null;

  const toggle = (slug: string) => {
    const next = new Set(selected);
    if (!next.delete(slug)) next.add(slug);
    onChange(next);
  };

  return (
    /* Uncontrolled: it stays open while heroes are toggled. */
    <Combobox
      trigger={
        <Button
          type="button"
          variant={selected.size > 0 ? "accent" : "outline"}
          size="sm"
          className="shrink-0 max-sm:h-11"
        >
          {t("heroFilter")}
          {selected.size > 0 && <span className="tabular-nums">{selected.size}</span>}
        </Button>
      }
      align="end"
      searchPlaceholder={t("heroFilter")}
      emptyMessage={t("pool.heroEmpty")}
      clear={
        selected.size > 0
          ? { label: t("heroFilterClear"), value: "__clear__", onSelect: () => onChange(new Set()) }
          : undefined
      }
    >
      <CommandGroup>
        {options.map((hero) => (
          <CommandItem key={hero.slug} value={hero.slug} onSelect={() => toggle(hero.slug)}>
            <CatalogEntityImage
              entity={{ name: hero.slug, image_path: getHeroIconUrl(hero.slug, hero.imagePath) }}
              size={20}
              decorative
            />
            <span className="min-w-0 flex-1 truncate capitalize">{hero.slug.replace(/-/g, " ")}</span>
            {/* cmdk's aria-selected follows the highlighted row, not the filter, so the filter state is spelled out. */}
            {selected.has(hero.slug) && <span className="sr-only">{t("heroFilterOn")}</span>}
            <ComboboxCheck selected={selected.has(hero.slug)} />
          </CommandItem>
        ))}
      </CommandGroup>
    </Combobox>
  );
}
