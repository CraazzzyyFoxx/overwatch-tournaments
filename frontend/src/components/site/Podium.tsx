import { Children, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { Crown } from "lucide-react";

import { PlayerAvatar } from "@/components/PlayerAvatar";
import Image from "@/components/ui/image";
import { cn, initials } from "@/lib/utils";

import styles from "./Podium.module.css";

/** How many stand on it; whoever comes next goes into `PodiumRows`. */
export const PODIUM = 3;

/** By order: the first stands in the middle, the second on its left, the third on its right. */
const PLACE_CLASS = [styles.p1, styles.p2, styles.p3];
/** By rank: the medal and the height of the step. */
const RANK_CLASS = [styles.r1, styles.r2, styles.r3];

export interface PodiumPlace {
  key: string | number;
  /** The place, where a tie makes it differ from the order (1, 1, 3): the medal, the step and the crown follow it. */
  rank?: number;
  /** Their profile; `null` for somebody who has none. */
  href: string | null;
  /** The whole name, under the pointer. */
  title?: string;
  name: string;
  /** The `#tag` under the name. */
  tag?: string | null;
  /** What to show instead of the name's first letter. */
  portrait?: { src: string; title: string } | null;
  /** The player's own avatar instead of a portrait, `null` for a player without one: initials then, and when it fails. */
  avatar?: string | null;
  /** A team's logo in the avatar's place, `null` for a team without one; its name wraps, no profile opens the rest. */
  mark?: ReactNode;
  /** One line under the name. */
  note?: ReactNode;
  /** The figure on the step, and the same figure formatted. */
  count: number;
  shown: string;
  /** Draws a × after the figure: it counts times. */
  times?: boolean;
  unit: string;
}

/**
 * The top three on a podium in medal colours, their figures on the steps. Inside `NumbersReveal` the steps rise and
 * the figures count up once; without it, or already on screen, it stands as drawn. `low` steps leave room beside a
 * shorter card; without `crowned` nobody has won yet.
 *
 * Server-safe: presentational only, no hooks.
 */
export function Podium({
  places,
  low = false,
  crowned = true
}: Readonly<{ places: readonly PodiumPlace[]; low?: boolean; crowned?: boolean }>) {
  return (
    <ol className={cn(styles.podium, low && styles.low)}>
      {places.slice(0, PODIUM).map((place, index) => {
        const team = place.mark !== undefined;
        const rank = place.rank ?? index + 1;
        const first = rank === 1;
        const avatarClass = cn("mb-2.5", first ? "size-[72px] text-headline" : "size-[46px] text-title");
        const body = (
          <>
            <span className={cn(styles.who, "flex max-w-full flex-col items-center px-1 pb-3.5")}>
              {crowned && first ? (
                <Crown
                  aria-hidden
                  className={cn(styles.crown, "mb-1.5 size-[34px] fill-current text-[color:var(--aqt-medal-gold)]")}
                />
              ) : null}
              {team ? (
                place.mark
              ) : place.avatar !== undefined ? (
                <PlayerAvatar
                  user={{ name: place.name, avatar_url: place.avatar }}
                  size={first ? 72 : 46}
                  className={cn(styles.avatar, styles.own, "border-0 font-display", avatarClass)}
                />
              ) : (
                <PodiumAvatar name={place.name} portrait={place.portrait} className={avatarClass} />
              )}
              <span
                className={cn(
                  "block max-w-full font-display font-bold text-[color:var(--aqt-fg)]",
                  team ? "text-balance hyphens-auto wrap-anywhere" : "truncate",
                  first ? "text-title" : "text-heading",
                  low && (first ? "max-sm:text-heading" : "max-sm:text-ui"),
                  team && "max-sm:text-ui"
                )}
              >
                {place.name}
              </span>
              {place.tag ? <span className="mt-0.5 text-label text-[color:var(--aqt-fg-faint)]">{place.tag}</span> : null}
              {place.note ? <span className="mt-1.5 text-label text-[color:var(--aqt-fg-muted)]">{place.note}</span> : null}
            </span>
            <span className={styles.slot}>
              <span className={styles.block}>
                <span className={cn("flex items-baseline font-display text-display", team && styles.share)}>
                  <b data-count={place.count} className={cn(styles.gradient, "font-extrabold tabular-nums")}>
                    {place.shown}
                  </b>
                  {place.times ? <span aria-hidden className={cn(styles.times, "font-extrabold")}>×</span> : null}
                </span>
                <span className="mt-1.5 text-label text-[color:var(--aqt-fg-muted)]">{place.unit}</span>
                <span aria-hidden className={styles.rank}>
                  {rank}
                </span>
              </span>
            </span>
          </>
        );
        const className = "flex flex-col items-center rounded-xl text-center";
        return (
          <li key={place.key} value={rank} className={cn(PLACE_CLASS[index], RANK_CLASS[rank - 1], "min-w-0")}>
            {place.href ? (
              <Link
                href={place.href}
                prefetch={false}
                title={place.title}
                className={cn(
                  styles.place,
                  className,
                  "focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-[color:var(--aqt-teal)]"
                )}
              >
                {body}
              </Link>
            ) : (
              <span title={place.title} className={className}>
                {body}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** The steps while it is not known who stands on them: no names, no medals. The text beside it says why. */
export function BlankPodium({ places = PODIUM }: Readonly<{ places?: number }>) {
  return (
    <div aria-hidden className={cn(styles.podium, styles.blank, "text-center")}>
      {Array.from({ length: places }, (_, index) => (
        <span key={index} className={cn(PLACE_CLASS[index], RANK_CLASS[index], styles.slot)}>
          <span className={styles.block}>
            <span className="font-display text-display font-extrabold text-[color:var(--aqt-fg-faint)]">?</span>
            <span className={styles.rank}>{index + 1}</span>
          </span>
        </span>
      ))}
    </div>
  );
}

/** Whoever comes after the podium, a row each: they rise in once the podium stands. */
export function PodiumRows({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <ol start={PODIUM + 1} className={cn(styles.rows, "mt-2.5")}>
      {Children.map(children, (row, index) => (
        <li className={styles.rise} style={{ "--d": `${1250 + index * 90}ms` } as CSSProperties}>
          {row}
        </li>
      ))}
    </ol>
  );
}

/** A row's figure as a share of the leader's. */
export function PodiumBar({ share, className }: Readonly<{ share: number; className?: string }>) {
  return (
    <span aria-hidden className={cn("block h-1 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-3)]", className)}>
      <span
        className={cn(styles.bar, "block h-full rounded-full bg-[color:var(--aqt-teal)]")}
        style={{ width: `${share * 100}%` }}
      />
    </span>
  );
}

/** A portrait, or the first letter of the name: in the step's medal colour on the podium, neutral in a row. */
export function PodiumAvatar({
  name,
  portrait,
  className
}: Readonly<{ name: string; portrait?: PodiumPlace["portrait"]; className: string }>) {
  return (
    <span
      aria-hidden
      title={portrait?.title}
      className={cn(
        styles.avatar,
        "relative grid shrink-0 place-items-center overflow-hidden rounded-full font-display font-bold",
        className
      )}
    >
      {portrait ? <Image src={portrait.src} alt="" fill sizes="72px" className="object-cover" /> : initials(name, 1)}
    </span>
  );
}
