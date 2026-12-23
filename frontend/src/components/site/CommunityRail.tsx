"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { STATUS_COLOR, useActiveEvents } from "@/components/site/SidebarNow";
import Image from "@/components/ui/image";
import { Separator } from "@/components/ui/separator";
import { useScopeControl } from "@/components/workspace/useScopeControl";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { BRAND_NAME } from "@/config/site";
import { displayStatus } from "@/lib/tournament/status";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@craazzzyyfoxx/admin-kit/ui/tooltip";

const MARK = 44;

/**
 * The communities as places, the way a chat app lists its servers: one click moves the whole site there, the platform
 * itself on top. A dot marks the ones with a tournament on, so the rail also says where to go.
 */
export function CommunityRail() {
  const t = useTranslations();
  const { workspaces, pickedId, allPicked, pickAll, pickWorkspace } = useScopeControl();
  const events = useActiveEvents("all");

  return (
    <div
      role="group"
      aria-label={t("nav.workspaces")}
      className="flex w-[4.25rem] shrink-0 flex-col items-center gap-2 overflow-y-auto overscroll-contain pb-3 pt-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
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
      <Separator className="my-0.5 w-8 shrink-0" />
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
    </div>
  );
}

/** One place on the rail; the bar at its left edge grows from nothing over hover to the picked one. */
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
          <span
            aria-hidden
            className="absolute left-0 top-1/2 h-0 w-1 -translate-y-1/2 rounded-r-full bg-[color:var(--aqt-fg-dim)] transition-[height] duration-150 group-hover/place:h-4 group-aria-[pressed=true]/place:h-8 group-aria-[pressed=true]/place:bg-[color:var(--aqt-teal)] motion-reduce:transition-none"
          />
          <span className="relative flex rounded-[11px] transition-shadow group-focus-visible/place:shadow-[0_0_0_2px_var(--aqt-bg),0_0_0_4px_var(--aqt-teal)]">
            <span className="flex opacity-55 saturate-[.6] transition-[opacity,filter] duration-150 group-hover/place:opacity-100 group-hover/place:saturate-100 group-focus-visible/place:opacity-100 group-aria-[pressed=true]/place:opacity-100 group-aria-[pressed=true]/place:saturate-100">
              {children}
            </span>
            {signal ? (
              <span
                aria-hidden
                className="absolute -bottom-1 -right-1 size-3.5 rounded-full border-[3px] border-[color:var(--aqt-bg)]"
                style={{ background: signal }}
              />
            ) : null}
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
