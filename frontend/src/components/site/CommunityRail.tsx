"use client";

import type { CSSProperties, ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { STATUS_COLOR, useActiveEvents } from "@/components/site/SidebarNow";
import { COMMUNITIES, currentNavHref } from "@/components/site/site-nav-groups";
import Image from "@/components/ui/image";
import { useScopeControl } from "@/components/workspace/useScopeControl";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { BRAND_NAME } from "@/config/site";
import { displayStatus } from "@/lib/tournament/status";
import { cn } from "@/lib/utils";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@craazzzyyfoxx/admin-kit/ui/tooltip";

const MARK = 44;
/** From one mark to the next (`h-11` and `gap-3`): what the tab moves by. */
const PITCH = 56;

/**
 * The communities as places, the way a chat app lists its servers: one click moves the whole site there, the platform
 * itself on top. The picked one stands on a tab of the sheet beside it; a ring marks a community with a tournament on.
 */
export function CommunityRail() {
  const t = useTranslations();
  const pathname = usePathname() ?? "/";
  const { workspaces, pickedId, allPicked, pickAll, pickWorkspace } = useScopeControl();
  const events = useActiveEvents("all");
  // The platform stands first; -1 while the saved community has not loaded.
  const picked = allPicked ? 0 : workspaces.findIndex((item) => item.id === pickedId) + 1 || -1;

  return (
    <div
      role="group"
      aria-label={t("nav.workspaces")}
      // A pixel wider than its column: the tab covers the sheet's own edge where the two join.
      className="relative z-10 -mr-px flex w-[calc(4.5rem+1px)] shrink-0 flex-col items-center gap-3 overflow-y-auto overscroll-contain pb-3 pr-px pt-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {picked >= 0 ? <Tab index={picked} /> : null}
      <Place
        label={BRAND_NAME}
        note={t("nav.allWorkspaces")}
        selected={allPicked}
        onClick={pickAll}
      >
        <Image
          src="/brand-mark.svg"
          alt=""
          width={MARK}
          height={MARK}
          className="size-11 rounded-[11px] border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card-2)]"
        />
      </Place>
      {workspaces.map((item) => {
        const event = events.find(({ tournament }) => tournament.workspace_id === item.id);
        return (
          <Place
            key={item.id}
            label={item.name}
            note={
              event
                ? `${event.tournament.name}, ${t(`common.statusBadge.${displayStatus(event.tournament)}`).toLowerCase()}`
                : undefined
            }
            signal={event ? STATUS_COLOR[event.variant] : undefined}
            selected={item.id === pickedId}
            onClick={() => pickWorkspace(item)}
          >
            <WorkspaceAvatar workspace={item} size={MARK} />
          </Place>
        );
      })}
      <Tooltip>
        <TooltipTrigger asChild>
          <HoverPrefetchLink
            href={COMMUNITIES.href}
            aria-label={t("nav.items.communities.title")}
            aria-current={currentNavHref(pathname) === COMMUNITIES.href ? "page" : undefined}
            className="flex size-11 shrink-0 items-center justify-center rounded-[11px] bg-[color:var(--aqt-overlay-2)] text-[color:var(--aqt-fg-dim)] outline-hidden transition-colors hover:bg-[color:var(--aqt-overlay-4)] hover:text-[color:var(--aqt-fg)] focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-[color:var(--aqt-overlay-4)] aria-[current=page]:text-[color:var(--aqt-teal)]"
          >
            <COMMUNITIES.icon aria-hidden className="size-5 stroke-[1.75]" />
          </HoverPrefetchLink>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={6}>
          {t("nav.items.communities.title")}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/** Where the sheet's edge turns out under a mark or under the reader: its hairline runs on round a hollow corner. */
export function HollowCorner({ className }: Readonly<{ className: string }>) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute size-[13px] bg-[radial-gradient(circle_at_0_0,transparent_11.6px,var(--aqt-border)_12px,var(--aqt-border)_12.6px,var(--aqt-card)_13px)]",
        className
      )}
    />
  );
}

/** The sheet's tab behind the picked mark: one hairline runs round both. */
function Tab({ index }: Readonly<{ index: number }>) {
  return (
    <span
      aria-hidden
      style={{ transform: `translateY(${index * PITCH}px)` }}
      className="absolute left-[7px] right-0 top-2 h-15 rounded-l-2xl border border-r-0 border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] transition-transform duration-[260ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none"
    >
      {/* The first tab is level with the sheet's top edge: there is no corner above it. */}
      {index > 0 ? <HollowCorner className="bottom-full right-0" /> : null}
      <HollowCorner className="right-0 top-full -scale-y-100" />
    </span>
  );
}

/** One place on the rail. The ring round it is its tournament's status, else the pointer's or the keyboard's. */
function Place({
  label,
  note,
  signal,
  selected,
  onClick,
  children
}: Readonly<{
  label: string;
  note?: string;
  signal?: string;
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <RowButton
          onClick={onClick}
          aria-pressed={selected}
          aria-label={note ? `${label}, ${note}` : label}
          className="group/place relative flex h-11 shrink-0 items-center justify-center rounded-none hover:bg-transparent focus-visible:ring-0"
        >
          <span className="relative flex">
            {children}
            <span
              aria-hidden
              style={signal ? ({ "--event": signal } as CSSProperties) : undefined}
              className="absolute -inset-1 rounded-[15px] border-2 border-[color:var(--event,transparent)] transition-colors group-hover/place:border-[color:var(--event,var(--aqt-border-3))] group-focus-visible/place:border-[color:var(--aqt-teal)]"
            />
          </span>
        </RowButton>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={6}>
        <b className="block font-semibold">{label}</b>
        {note ? <span className="block text-[color:var(--aqt-fg-muted)]">{note}</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}
