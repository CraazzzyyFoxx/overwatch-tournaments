import type { ReactNode } from "react";
import Link from "next/link";

import Image from "@/components/ui/image";
import { cn } from "@/lib/utils";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

/**
 * A picture card's hover and focus: a teal frame and a soft teal glow under it. One `:is()` variant so the two
 * states cannot drift apart. The community cards glow the same way.
 */
export const FEATURED_GLOW =
  "[&:is(:hover,:focus-visible)]:border-[color:color-mix(in_srgb,var(--aqt-teal)_65%,transparent)] [&:is(:hover,:focus-visible)]:shadow-[0_0_0_1px_color-mix(in_srgb,var(--aqt-teal)_25%,transparent),0_22px_44px_-22px_color-mix(in_srgb,var(--aqt-teal)_55%,transparent)]";

/** The stage's name: the largest line of the page. */
export const STAGE_TITLE_CLASS =
  "text-balance font-display text-display font-extrabold text-[color:var(--aqt-fg)] [overflow-wrap:anywhere]";

/** The link inside that name, stretched over the whole stage; its buttons stand above it (`relative z-10`). */
export const STAGE_LINK_CLASS = "after:absolute after:inset-0 after:rounded-2xl";

/** The stage's side panel, frosted so its lines read over any picture. */
export const STAGE_PANEL_CLASS =
  "rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:color-mix(in_srgb,var(--aqt-bg)_84%,transparent)] p-4 backdrop-blur-md";

/**
 * The one event a page opens with, across its full width over its own picture: what it is and what to do about it on
 * the left, its panel (`aside`) on the right. The home, a community's page and the mixes open with it.
 *
 * Server-safe: presentational only, no hooks.
 */
export function Stage({
  picture,
  aside,
  children
}: Readonly<{ picture: string | null | undefined; aside?: ReactNode; children: ReactNode }>) {
  return (
    <article className="relative isolate flex min-h-[22rem] flex-col justify-end overflow-hidden rounded-2xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] lg:min-h-[25rem]">
      {picture ? (
        <Image src={picture} alt="" fill priority sizes="(min-width: 1440px) 1360px, 100vw" className="-z-10 select-none object-cover" />
      ) : null}
      {/* Readable lines over any artwork: from below on a phone, from the left on a wide card. */}
      <span
        aria-hidden
        className="absolute inset-0 -z-10 bg-gradient-to-t from-[color:var(--aqt-bg)] via-[color:color-mix(in_srgb,var(--aqt-bg)_84%,transparent)] via-70% to-transparent lg:bg-gradient-to-r lg:via-45% lg:via-[color:color-mix(in_srgb,var(--aqt-bg)_70%,transparent)] lg:to-88%"
      />
      <div className="grid gap-6 p-5 pt-28 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-end lg:p-8">
        <div className="flex min-w-0 flex-col items-start gap-3.5">{children}</div>
        {aside}
      </div>
    </article>
  );
}

/** Another one like the stage's, small: a state in its own hue, the name and one line over the picture. */
export function StageCard({
  href,
  picture,
  state,
  hue,
  name,
  line
}: Readonly<{
  href: string;
  picture: string | null | undefined;
  state?: string;
  hue?: string;
  name: string;
  line: string;
}>) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={cn(
        "relative isolate flex min-h-[7.5rem] w-full flex-col justify-end gap-1 overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] p-3.5 transition-[border-color,box-shadow]",
        FEATURED_GLOW
      )}
    >
      {picture ? <Image src={picture} alt="" fill sizes="(min-width: 1280px) 440px, 100vw" className="-z-10 object-cover" /> : null}
      <span aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-t from-[color:var(--aqt-bg)] to-transparent" />
      {state ? (
        <span className="text-label font-semibold" style={{ color: hue }}>
          {state}
        </span>
      ) : null}
      <b className="truncate font-display text-ui font-bold">{name}</b>
      <span className="truncate text-label text-[color:var(--aqt-fg-muted)]">{line}</span>
    </Link>
  );
}

export function StageSkeleton() {
  return <Skeleton className="h-[22rem] w-full rounded-2xl lg:h-[25rem]" />;
}
