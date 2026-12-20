"use client";

import Link from "next/link";
import { ChevronDown, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuthProfile } from "@/hooks/useAuthProfile";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import type { RecapSeason } from "@/types/recap.types";

import { useRecapCatalog } from "./RecapEntryCatalog";
import { archiveSeasons, personalHref } from "./RecapEntryModel";

/**
 * The own-profile door to the yearly recap: the newest year as a button, and a
 * menu with every earlier one when there is more than one. Only the account's
 * linked player sees it (a recap is private to its owner), and only that
 * profile asks the catalog at all.
 */
export function RecapEntryProfileLink({ playerId }: Readonly<{ playerId: number }>) {
  const t = useTranslations("recapEntry.profile");
  const { user, status } = useAuthProfile();
  const own = status === "authenticated" && user?.primaryLinkedPlayer?.playerId === playerId;
  const { data } = useRecapCatalog({ enabled: own });
  const seasons = own ? archiveSeasons(data) : [];
  const [latest, ...earlier] = seasons;
  if (!latest) return null;

  const label = (season: RecapSeason) => t("year", { year: season.year });

  if (earlier.length === 0) {
    return (
      <Button asChild variant="outline" size="sm">
        <Link href={personalHref(latest.year)} prefetch={false}>
          <Sparkles aria-hidden />
          {label(latest)}
        </Link>
      </Button>
    );
  }

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" aria-label={t("archive")}>
          <Sparkles aria-hidden />
          {label(latest)}
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {seasons.map((season) => (
          <DropdownMenuItem key={season.year} asChild>
            <Link href={personalHref(season.year)} prefetch={false}>
              {label(season)}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
