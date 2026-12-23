import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowRight, CircleAlert, Info } from "lucide-react";

import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { cn } from "@/lib/utils";
import { RetryButton } from "./RetryButton";

/**
 * The "open layout" of the platform pages (home, community page, organizer
 * page): sections on hairline rules instead of boxes. Line hierarchy — section
 * rule (fg-faint) > column/item rules (border-3) > rows (border).
 *
 * Presentational and hook-light (`useTranslations` only), so every export here
 * renders from a Server Component as well as from a client one.
 */

/** Lead paragraph under a hero title (mock `.lede`). */
export const LEDE_CLASS =
  "max-w-[40rem] text-pretty text-ui leading-[1.6] text-[color:var(--aqt-fg-muted)]";

/** Section h2 / standalone large title (mock `.sec .h-title`). */
export const SECTION_TITLE_CLASS =
  "text-balance font-display text-title font-bold text-[color:var(--aqt-fg)]";

/** A page's stack of sections, one `--section-gap` apart (mock `.home`, `.ws-main`, `.gw`). */
export function SectionStack({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  return <div className={cn("flex flex-col gap-[var(--section-gap)]", className)}>{children}</div>;
}

/**
 * One section of the page. `closed` draws the rule under the page's "now"
 * block — the only section that closes with one.
 */
export function Section({
  labelledBy,
  closed = false,
  id,
  className,
  children
}: Readonly<{ labelledBy: string; closed?: boolean; id?: string; className?: string; children: ReactNode }>) {
  return (
    <section
      id={id}
      aria-labelledby={labelledBy}
      className={cn(
        "scroll-mt-[var(--aqt-sticky-top)]",
        closed && "border-b border-[color:var(--aqt-fg-faint)] pb-10",
        className
      )}
    >
      {children}
    </section>
  );
}

/** "View all →" — the exit of a digest block (mock `.more`). */
export function MoreLink({
  href,
  children,
  className,
  ...rest
}: Readonly<{ href: string; children: ReactNode; className?: string; "aria-hidden"?: boolean; tabIndex?: number }>) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={cn(
        "group/more inline-flex min-h-8 items-center gap-1.5 rounded-md text-caption font-semibold",
        "text-[color:var(--aqt-teal)] hover:text-[color:color-mix(in_srgb,var(--aqt-teal)_78%,white)]",
        className
      )}
      {...rest}
    >
      {children}
      <ArrowRight
        className="size-3.5 transition-transform duration-150 group-hover/more:translate-x-0.5"
        aria-hidden
      />
    </Link>
  );
}

/**
 * Section head: a rubric over a large title, an optional dim line under it,
 * and the section's exit (a "more" link) or controls on the right.
 */
export function SectionHead({
  rubric,
  title,
  titleId,
  sub,
  aside
}: Readonly<{ rubric?: ReactNode; title: ReactNode; titleId: string; sub?: ReactNode; aside?: ReactNode }>) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div>
        {rubric ? <Eyebrow className="mb-1.5 block">{rubric}</Eyebrow> : null}
        <h2 id={titleId} className={SECTION_TITLE_CLASS}>
          {title}
        </h2>
        {sub ? <p className="mt-1.5 text-body text-[color:var(--aqt-fg-dim)]">{sub}</p> : null}
      </div>
      {aside}
    </div>
  );
}

/** Open column: an uppercase head between two rules, rows flush under it (mock `.col`). */
export function Column({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  return <div className={cn("min-w-0", className)}>{children}</div>;
}

export function ColumnHead({ title, sub }: Readonly<{ title: ReactNode; sub?: ReactNode }>) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-y border-t-[color:var(--aqt-border-3)] border-b-[color:var(--aqt-border)]">
      <Eyebrow as="h3" tone="muted">
        {title}
      </Eyebrow>
      {sub ? <span className="whitespace-nowrap text-caption text-[color:var(--aqt-fg-dim)]">{sub}</span> : null}
    </div>
  );
}

/** The open layout's state row (mock `.state`): an icon beside a bold line and its reason. */
function StateRow({
  icon,
  title,
  dashed = false,
  role,
  children
}: Readonly<{ icon: ReactNode; title: ReactNode; dashed?: boolean; role?: "status"; children?: ReactNode }>) {
  return (
    <div
      role={role}
      className={cn(
        "flex items-start gap-3 py-[18px] text-body text-[color:var(--aqt-fg-muted)]",
        dashed && "rounded-xl border border-dashed border-[color:var(--aqt-border-2)] px-[18px]"
      )}
    >
      {icon}
      <div>
        <b className="mb-0.5 block font-semibold text-[color:var(--aqt-fg)]">{title}</b>
        {children}
      </div>
    </div>
  );
}

/**
 * A block that failed to load. `dashed` frames a whole section's body; the
 * default is the inline variant inside a column. Says it is an error and not
 * an empty list, and offers a retry.
 */
export function OpenLoadError({ what, dashed = false }: Readonly<{ what?: string; dashed?: boolean }>) {
  const t = useTranslations("site.state");
  return (
    <StateRow
      role="status"
      dashed={dashed}
      icon={<CircleAlert className="mt-0.5 size-4 shrink-0 text-[color:var(--aqt-rose)]" aria-hidden />}
      title={what ? t("loadFailedWhat", { what }) : t("loadFailed")}
    >
      {dashed ? (
        <>
          {t("notEmpty")}
          <br />
        </>
      ) : null}
      <RetryButton />
    </StateRow>
  );
}

/** "Nothing yet" inside a column, with the reason (mock `.state` + info icon). */
export function OpenEmptyRow({ children }: Readonly<{ children?: ReactNode }>) {
  const t = useTranslations("site.state");
  return (
    <StateRow
      icon={<Info className="mt-0.5 size-4 shrink-0 text-[color:var(--aqt-fg-faint)]" aria-hidden />}
      title={t("empty")}
    >
      {children}
    </StateRow>
  );
}
