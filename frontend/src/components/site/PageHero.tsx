import type { CSSProperties, ReactNode } from "react";

import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { cn } from "@/lib/utils";

/**
 * The page's head: what the page is, how much of it there is, what to do here. Not a card: it stands on the page's
 * own ground under the top bar. A page about one object (a tournament, a player) draws its own head over the object's
 * picture (`ObjectBackdrop`) with the title in `OBJECT_TITLE_CLASS`.
 *
 * Server-safe: presentational only, no hooks.
 */

/** The `h1` of a page about one object (a tournament, a player, a community): the name is the page. */
export const OBJECT_TITLE_CLASS =
  "min-w-0 font-display text-headline font-extrabold leading-[1.05] tracking-[-0.02em] text-[color:var(--aqt-fg)] [overflow-wrap:anywhere] md:text-[length:clamp(2.125rem,2.7vw,2.75rem)]";

interface PageHeroProps {
  /** Where the page belongs, above the title. */
  eyebrow?: ReactNode;
  title: ReactNode;
  /** How many the page lists, beside its title. Only where nothing else on the page already counts them. */
  count?: ReactNode;
  /** A supporting sentence under the title. */
  lede?: ReactNode;
  /** Pills beside the title (status, format). */
  meta?: ReactNode;
  /** The page's buttons. */
  actions?: ReactNode;
  /** The trailing column: the page's own controls. */
  aside?: ReactNode;
  /** `HeroStamp`s under the title. */
  stamp?: ReactNode;
}

export function PageHero({ eyebrow, title, count, lede, meta, actions, aside, stamp }: Readonly<PageHeroProps>) {
  return (
    <header className="flex min-w-0 flex-wrap items-center justify-between gap-x-8 gap-y-4">
      <div className="min-w-0 flex-1 basis-80">
        {eyebrow ? <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1">{eyebrow}</div> : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1 className="min-w-0 font-onest text-title font-semibold text-[color:var(--aqt-fg)] md:text-headline">
            {title}
          </h1>
          {count === undefined || count === null ? null : (
            <span className="aqt-tnum font-onest text-title font-medium text-[color:var(--aqt-fg-faint)] md:text-headline">
              {count}
            </span>
          )}
          {meta ? <div className="flex flex-wrap items-center gap-2">{meta}</div> : null}
        </div>
        {lede ? <p className="mt-1.5 max-w-[52rem] text-ui text-[color:var(--aqt-fg-muted)]">{lede}</p> : null}
        {stamp ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-6 gap-y-2 empty:hidden">{stamp}</div>
        ) : null}
      </div>
      {/* `empty:hidden`: `actions` is often a fragment whose children each decide whether they render. */}
      {actions ? <div className="flex flex-wrap items-center gap-2.5 empty:hidden">{actions}</div> : null}
      {aside ? <div className="min-w-0 lg:shrink-0">{aside}</div> : null}
    </header>
  );
}

/** A small label with a normal-case value beneath it. */
export function HeroStamp({ label, value }: Readonly<{ label: ReactNode; value: ReactNode }>) {
  return (
    <Eyebrow>
      {label}
      <b className="mt-1 block text-ui font-semibold normal-case tracking-normal tabular-nums text-[color:var(--aqt-fg)]">
        {value}
      </b>
    </Eyebrow>
  );
}

/**
 * A framed band: a marketing section, a draft with nothing to show yet, the admin's draft controls. A teal hairline
 * and one soft glow in `tint`; `plain` drops both.
 */
export function HeroFrame({
  children,
  className,
  plain = false,
  tint = "var(--aqt-teal)"
}: Readonly<{
  children: ReactNode;
  className?: string;
  plain?: boolean;
  /** Colour of the corner glow (any CSS colour). */
  tint?: string;
}>) {
  return (
    <section
      className={cn(
        "relative isolate overflow-hidden rounded-2xl border border-[color:var(--aqt-border)]",
        plain ? "bg-[color:var(--aqt-bg-2)]" : "bg-[color:var(--aqt-bg)]",
        className
      )}
    >
      {plain ? null : (
        <>
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 z-[2] h-0.5 bg-[color:var(--aqt-teal)]"
          />
          <span
            aria-hidden
            className="aqt-hero-tint pointer-events-none absolute inset-0"
            style={{ "--aqt-hero-tint": tint } as CSSProperties}
          />
        </>
      )}
      <div className="relative z-[1]">{children}</div>
    </section>
  );
}
