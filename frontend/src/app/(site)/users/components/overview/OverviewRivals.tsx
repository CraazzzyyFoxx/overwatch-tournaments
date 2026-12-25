import { useTranslations } from "next-intl";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import PlayerName from "@/components/PlayerName";
import { CardSurface } from "@/components/profile/atoms";
import { cn } from "@/lib/utils";
import type { UserRival } from "@/types/user.types";

const LESS = "text-[color:var(--aqt-fg-dim)]";

/** The opponents the player traded the most kills with, in the best-teammates card's rows. */
const OverviewRivals = ({ rivals }: { rivals: UserRival[] }) => {
  const t = useTranslations("users.overview.rivals");
  return (
    <CardSurface flush title={t("title")}>
      <div data-players>
        {rivals.map(({ user_id, display, avatar_url, maps, kills, deaths }) => {
          const score = t("score", { kills, deaths });
          return (
            <div
              key={user_id}
              className="relative grid grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-[color:var(--aqt-border)] px-4.5 py-2.5 transition-colors hover:bg-[color:var(--aqt-overlay-2)]"
            >
              <PlayerAvatar user={{ name: display.name, avatar_url }} size={26} />
              <div className="min-w-0">
                {/* The name's link covers the row, avatar included. */}
                <PlayerName
                  display={display}
                  className="text-caption text-[color:var(--aqt-fg)] [&_a]:after:absolute [&_a]:after:inset-0"
                />
                <div className="aqt-tnum text-label text-[color:var(--aqt-fg-dim)]">{t("maps", { maps })}</div>
              </div>
              <span
                role="img"
                aria-label={score}
                className="aqt-tnum whitespace-nowrap text-caption font-bold text-[color:var(--aqt-fg)]"
              >
                <span className={cn(kills < deaths && LESS)}>{kills}</span>
                <span className="text-[color:var(--aqt-fg-faint)]"> : </span>
                <span className={cn(deaths < kills && LESS)}>{deaths}</span>
              </span>
            </div>
          );
        })}
        <div className="px-4.5 py-2.5 text-right text-label text-[color:var(--aqt-fg-dim)]">{t("hint")}</div>
      </div>
    </CardSurface>
  );
};

export default OverviewRivals;
