"use client";

import { Users } from "lucide-react";
import { useTranslations } from "next-intl";

import { UserSearchCombobox } from "@/components/kit/UserSearchCombobox";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import { useFavoritePlayers } from "@/hooks/useFavoritePlayers";
import { canonicalDisplay } from "@/lib/player";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

const SEAT =
  "flex min-w-0 items-center gap-4 rounded-xl border border-dashed border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card)] p-5";
const FACE =
  "grid size-14 shrink-0 place-items-center rounded-2xl bg-[color:var(--aqt-card-2)] text-[color:var(--aqt-fg-dim)]";

/** Before a player is chosen: the two seats of the comparison, and the viewer's favorites one tap away. */
export default function CompareStart({ onPick }: Readonly<{ onPick: (userId: number) => void }>) {
  const t = useTranslations();
  const { favoritePlayers } = useFavoritePlayers();

  return (
    <div className="space-y-4">
      <div className="grid items-center gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:gap-6">
        <div className={SEAT}>
          <span aria-hidden className={FACE}>
            <Users className="size-6" />
          </span>
          <UserSearchCombobox
            placeholder={t("users.compare.findPlayer")}
            triggerAriaLabel={t("users.compare.findPlayer")}
            clearLabel={null}
            onSelect={(user) => {
              if (user) onPick(user.id);
            }}
          />
        </div>
        <span className="text-center text-body text-[color:var(--aqt-fg-muted)]">{t("users.compare.versus")}</span>
        <div className={SEAT}>
          <span aria-hidden className={FACE}>
            <Users className="size-6" />
          </span>
          <p className="min-w-0 text-body font-semibold text-[color:var(--aqt-fg)]">
            {t("users.compare.againstAverage")}
            <span className="block text-caption font-normal text-[color:var(--aqt-fg-muted)]">
              {t("users.compare.orSecondPlayer")}
            </span>
          </p>
        </div>
      </div>
      {favoritePlayers.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span id="compare-favorites" className="text-caption text-[color:var(--aqt-fg-muted)]">
            {t("users.compare.favorites")}
          </span>
          <ul aria-labelledby="compare-favorites" className="flex flex-wrap gap-2">
            {favoritePlayers.map((player) => (
              <li key={player.id}>
                <Button variant="outline" size="sm" onClick={() => onPick(player.id)} className="pl-1.5">
                  <PlayerAvatar user={{ name: player.name, avatar_url: player.avatar_url ?? null }} size={20} />
                  {canonicalDisplay(player.name).name}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
