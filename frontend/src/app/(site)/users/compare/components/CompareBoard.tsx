"use client";

import { Users } from "lucide-react";
import { useTranslations } from "next-intl";

import type { CompareSide } from "@/app/(site)/users/compare/hooks/useCompareSide";
import DivisionIcon from "@/components/DivisionIcon";
import { UserSearchCombobox } from "@/components/kit/UserSearchCombobox";
import {
  BOARD,
  BOARD_CENTER,
  BOARD_SIDE,
  BOARD_SIDE_TWO,
  SIDE_TEXT
} from "@/components/match/EncounterAtoms";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { SearchableImageSelect, type SearchableImageOption } from "@/components/ui/searchable-image-select";
import { useFavoritePlayers } from "@/hooks/useFavoritePlayers";
import { canonicalDisplay } from "@/lib/player";
import { cn, initials } from "@/lib/utils";
import type { UserCompareResponse } from "@/types/user.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

/** The picker's trigger as the side's name: no field around it, the chevron tells it opens. */
const NAME_TRIGGER =
  "h-auto w-auto max-w-full justify-start gap-1 border-transparent bg-transparent p-0 font-display text-caption font-extrabold leading-tight shadow-none hover:border-transparent hover:bg-transparent aria-expanded:border-transparent sm:text-title lg:text-headline";

export interface CompareHeroPick {
  value: number | undefined;
  onChange: (heroId: number | undefined) => void;
  options: SearchableImageOption[];
  disabled: boolean;
  loading: boolean;
}

interface CompareBoardSide {
  side: CompareSide;
  /** What is said of the side under its name; `undefined` while it loads. */
  line: string | undefined;
  onPick: (userId: number | undefined) => void;
  /** The character of this side, in the character comparison. */
  hero?: CompareHeroPick;
}

/** Who is compared with whom, each side picked by its own name. Between them, how their matches against each other ended. */
export function CompareBoard({
  subject,
  target,
  headToHead
}: Readonly<{
  subject: CompareBoardSide;
  target: CompareBoardSide;
  headToHead: UserCompareResponse["baseline"]["head_to_head"] | undefined;
}>) {
  const t = useTranslations("users.compare");
  const met = headToHead ? headToHead.wins + headToHead.losses + headToHead.draws : 0;

  return (
    <div className={cn(BOARD, "max-md:items-start")}>
      <Side slot={1} {...subject} />
      <div className={BOARD_CENTER}>
        {headToHead && met > 0 ? (
          <>
            <p className="flex items-center gap-3 font-display text-[length:clamp(1.75rem,7vw,3.5rem)] font-extrabold leading-none tabular-nums md:gap-4">
              <span className={SIDE_TEXT[1]}>{headToHead.wins}</span>
              <span aria-hidden className="text-title text-[color:var(--aqt-fg-faint)]">
                :
              </span>
              <span className={SIDE_TEXT[2]}>{headToHead.losses}</span>
            </p>
            <p className="max-w-20 text-balance text-center text-label text-[color:var(--aqt-fg-muted)] md:max-w-none md:text-caption">
              {t("headToHead", { draws: headToHead.draws })}
            </p>
          </>
        ) : (
          <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("versus")}</p>
        )}
      </div>
      <Side slot={2} {...target} />
    </div>
  );
}

function Side({ slot, side, line, onPick, hero }: Readonly<CompareBoardSide & { slot: 1 | 2 }>) {
  const t = useTranslations();
  const { favoritePlayers } = useFavoritePlayers();
  const isAverage = side.userId === undefined;

  return (
    <div className={cn(BOARD_SIDE, slot === 2 && BOARD_SIDE_TWO)}>
      <div className="relative size-14 shrink-0 md:size-[88px]">
        <div className="relative grid h-full w-full place-items-center overflow-hidden rounded-2xl border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card-2)]">
          {isAverage ? (
            <Users aria-hidden className="size-6 text-[color:var(--aqt-fg-dim)] md:size-8" />
          ) : side.avatar ? (
            <Avatar aria-hidden className="h-full w-full rounded-none">
              <AvatarImage src={side.avatar} className="object-cover" />
              <AvatarFallback className="rounded-none text-heading font-bold">{initials(side.name ?? "")}</AvatarFallback>
            </Avatar>
          ) : (
            <Skeleton className="h-full w-full rounded-none" />
          )}
        </div>
        {side.role?.division != null ? (
          <div
            className="absolute -bottom-2 -right-2 md:-bottom-2.5 md:-right-2.5"
            title={t("users.profile.header.divisionTitle", {
              role: side.roleName ?? "",
              division: String(side.role.division)
            })}
          >
            <DivisionIcon
              division={side.role.division}
              tournamentGrid={side.role.division_grid_version}
              discipline={side.discipline ?? undefined}
              width={42}
              height={42}
              className="size-7 md:size-[42px]"
            />
          </div>
        ) : null}
      </div>

      <div className={cn("flex w-full min-w-0 flex-col gap-1 md:w-auto", slot === 2 ? "items-end" : "items-start")}>
        <UserSearchCombobox
          value={side.userId}
          selectedLabel={side.name}
          labelLoading={side.nameLoading}
          labelOf={(user) => canonicalDisplay(user.name).name}
          suggestions={favoritePlayers}
          placeholder={t("users.compare.againstAverage")}
          triggerAriaLabel={
            slot === 1
              ? t("users.compare.pickSubject", { name: side.name ?? "" })
              : t("users.compare.pickTarget", { name: side.name ?? t("users.compare.averagePlayer") })
          }
          clearLabel={slot === 1 ? null : t("users.compare.averagePlayer")}
          triggerClassName={cn(NAME_TRIGGER, !isAverage && SIDE_TEXT[slot])}
          onSelect={(user) => onPick(user?.id)}
        />
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">
          {line ?? <Skeleton variant="text" className="w-32 max-w-full" />}
        </p>
        {hero ? (
          <SearchableImageSelect
            value={hero.value === undefined ? undefined : String(hero.value)}
            onValueChange={(value) => hero.onChange(value === undefined ? undefined : Number(value))}
            options={hero.options}
            placeholder={t("users.compare.allHeroes")}
            searchPlaceholder={t("users.compare.filters.searchHero")}
            ariaLabel={t(slot === 1 ? "users.compare.filters.primaryHero" : "users.compare.filters.compareHero")}
            isLoading={hero.loading}
            disabled={hero.disabled}
            size="sm"
            triggerClassName="mt-1 w-auto max-w-full md:max-w-52"
          />
        ) : null}
      </div>
    </div>
  );
}
