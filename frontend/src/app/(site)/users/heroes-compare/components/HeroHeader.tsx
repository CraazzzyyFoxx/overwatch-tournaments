"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";

import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS } from "@/components/site/PageHero";
import { SearchableImageSelect, type SearchableImageOption } from "@/components/ui/searchable-image-select";
import { useRoleName } from "@/hooks/useRoleName";
import { characterClass } from "@/lib/catalog/attrs";
import { findRole, ratedDimension } from "@/lib/roster/ontology";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { DisciplineMetadata } from "@/types/discipline.types";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

/**
 * The head of a character's board: the character is the page, so its name is the title, its portrait stands behind
 * it, and the name opens the search through every character. Until one is known the title names the page.
 */
export default function HeroHeader({
  hero,
  loading,
  options,
  ontology,
  onSelect,
  facts
}: Readonly<{
  hero: CatalogEntityRead | undefined;
  /** The page still looks for the character to open on. */
  loading: boolean;
  options: SearchableImageOption[];
  ontology: DisciplineMetadata | undefined;
  onSelect: (id: number) => void;
  /** One line under the name. */
  facts: ReactNode;
}>) {
  const t = useTranslations("users.heroesCompare");
  const nameOf = useRoleName();
  const heroClass = characterClass(hero);
  const dimension = ontology ? (ratedDimension(ontology)?.code ?? null) : null;
  const role = ontology && dimension && heroClass ? findRole(ontology, { dimension, role: heroClass }) : null;
  const title = hero?.name ?? t("hero.title");

  return (
    <>
      <ObjectBackdrop src={hero?.image_path} kind="figure" />
      <header data-over-art="" className="grid min-w-0 justify-items-start gap-1.5 md:pt-5">
        {heroClass ? (
          <p className="flex items-center gap-2 text-body text-[color:var(--aqt-fg-muted)]">
            {role && dimension ? (
              <PlayerRoleIcon role={{ dimension, role: role.code }} ontology={ontology} size={16} decorative />
            ) : null}
            {role ? nameOf(role) : heroClass}
          </p>
        ) : null}
        <h1 className={OBJECT_TITLE_CLASS}>
          {loading ? (
            <>
              <span className="sr-only">{title}</span>
              <Skeleton variant="text" className="w-56 max-w-full" />
            </>
          ) : options.length > 0 ? (
            <SearchableImageSelect
              value={hero ? String(hero.id) : undefined}
              onValueChange={(id) => id !== undefined && onSelect(Number(id))}
              options={options}
              clearable={false}
              placeholder={t("filters.selectHero")}
              searchPlaceholder={t("filters.searchHeroes")}
              trigger={
                <Button
                  variant="ghost"
                  size="inline"
                  title={t("filters.selectHero")}
                  className="max-w-full gap-2 whitespace-normal text-left font-extrabold hover:bg-transparent"
                >
                  {title}
                  <ChevronDown aria-hidden className="size-6 shrink-0 text-[color:var(--aqt-fg-dim)]" />
                </Button>
              }
            />
          ) : (
            title
          )}
        </h1>
        {facts ? <div className="min-h-[1.4em] text-body text-[color:var(--aqt-fg-muted)]">{facts}</div> : null}
      </header>
    </>
  );
}
