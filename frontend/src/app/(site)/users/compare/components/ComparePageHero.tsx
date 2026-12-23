"use client";

import { CircleHelp } from "lucide-react";
import { useTranslations } from "next-intl";

import type { CompareScope } from "@/app/(site)/users/compare/types";
import { PageHero } from "@/components/site/PageHero";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { GameFilterHint } from "@/components/workspace/GameFilterHint";

/** A narrow phone shares the row by the labels' own lengths, and a label that still does not fit takes a second line. */
const SCOPE_CLASS = "flex-auto max-sm:h-auto max-sm:min-h-6 max-sm:px-2 max-sm:py-0.5 sm:flex-none";

interface ComparePageHeroProps {
  /**
   * Under "all games" the page shows one game it picked itself: its name, worn by a chip that opens the site's game
   * switcher. `null` when the switcher already names the game.
   */
  gameHint: string | null;
  scope: CompareScope;
  onScopeChange: (scope: CompareScope) => void;
}

/** The page's header (the comparison starts right under it): which game, and what is compared. */
const ComparePageHero = ({ gameHint, scope, onScopeChange }: ComparePageHeroProps) => {
  const t = useTranslations();

  return (
    <PageHero
      title={t("users.compare.hero.title")}
      actions={
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm">
              <CircleHelp aria-hidden />
              {t("users.compare.hero.guideAction")}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-90 max-w-[calc(100vw-2rem)]">
            <div className="space-y-2">
              <div className="font-onest text-sm font-bold text-[color:var(--aqt-fg)]">
                {t("users.compare.guide.heading")}
              </div>
              <ol className="list-decimal space-y-1.5 pl-4 text-sm text-[color:var(--aqt-fg-muted)]">
                <li>{t("users.compare.guide.step1")}</li>
                <li>{t("users.compare.guide.step2")}</li>
                <li>{t("users.compare.guide.step3")}</li>
                <li>{t("users.compare.guide.step4")}</li>
                <li>{t("users.compare.guide.step5")}</li>
                <li>{t("users.compare.guide.step6")}</li>
              </ol>
            </div>
          </PopoverContent>
        </Popover>
      }
      aside={
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center lg:justify-end">
          {gameHint ? (
            <GameFilterHint className="self-start sm:self-auto">
              {t("common.discipline.gameHint", { game: gameHint })}
            </GameFilterHint>
          ) : null}
          <ToggleGroup
            variant="pill"
            size="sm"
            value={scope}
            onValueChange={(value) => onScopeChange(value as CompareScope)}
            aria-label={t("users.compare.filters.compareScope")}
            className="w-full sm:w-auto"
          >
            <ToggleGroupItem value="overall" className={SCOPE_CLASS}>
              {t("users.compare.filters.overallPerformance")}
            </ToggleGroupItem>
            <ToggleGroupItem value="hero" className={SCOPE_CLASS}>
              {t("users.compare.filters.heroMapPerformance")}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      }
    />
  );
};

export default ComparePageHero;
