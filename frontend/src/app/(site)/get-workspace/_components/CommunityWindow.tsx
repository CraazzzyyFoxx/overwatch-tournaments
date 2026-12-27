import type { CSSProperties, ReactNode } from "react";
import { useTranslations } from "next-intl";

import { TournamentStatusPill, type TournamentStatusVariant } from "@/components/tournaments/StatusPill";
import { GLASS_CLASS } from "@/components/tournaments/TournamentFacts";
import Image from "@/components/ui/image";
import { WorkspaceAvatar, type WorkspaceAvatarSource } from "@/components/workspace/WorkspaceAvatar";
import { cn } from "@/lib/utils";

/** The tournament the window's page opens with, over its picture. */
export interface WindowEvent {
  picture: string | null;
  status: TournamentStatusVariant;
  statusLabel: string;
  title: string;
  line: string;
}

const SHEET_CLASS = "border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]";

/** The sidebar's rows, in its three groups. */
const NAV = [
  ["nav.app.home"],
  ["nav.items.tournaments.title", "nav.items.encounters.title", "nav.items.mixes.title"],
  ["nav.items.users.title", "nav.items.achievements.title", "nav.items.statistics.title"]
] as const;

/**
 * A community's site in a browser window: the address, then the shell as `SiteShell` draws it (the rail with the
 * community's tab, the menu under its name) around its page and the tournament on it. `own` is the site at the
 * community's own address: no rail, its mark in the menu, its `palette`. The hero shows the community being created
 * in it, the domains section a real one. A narrow window keeps the page alone, as a phone does.
 *
 * Only the address is read out: the form or the choice beside the window says the rest.
 */
export function CommunityWindow({
  address,
  addressId,
  workspace,
  example = false,
  own = false,
  palette,
  marks,
  event
}: Readonly<{
  address: ReactNode;
  addressId?: string;
  workspace: WorkspaceAvatarSource;
  /** Nothing typed yet: the name is an example, dimmed. */
  example?: boolean;
  own?: boolean;
  palette?: Record<string, string>;
  /** Other communities' marks under this one's on the rail. */
  marks?: ReactNode;
  event: WindowEvent;
}>) {
  const t = useTranslations();
  const picture = event.picture;

  return (
    <div
      style={palette as CSSProperties | undefined}
      className="@container overflow-hidden rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-bg)] text-[color:var(--aqt-fg)]"
    >
      <p
        id={addressId}
        className="border-b border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] px-3.5 py-2 text-caption text-[color:var(--aqt-fg-dim)] [overflow-wrap:anywhere]"
      >
        {address}
      </p>
      <div
        aria-hidden
        className={cn(
          "grid h-[17rem] @md:h-[21rem]",
          own ? "@md:grid-cols-[9.25rem_minmax(0,1fr)]" : "@md:grid-cols-[3rem_8rem_minmax(0,1fr)]"
        )}
      >
        {own ? null : (
          <div className="flex flex-col items-center gap-2 pt-2.5 @max-md:hidden">
            <Image src="/brand-mark.svg" alt="" width={30} height={30} />
            {/* The picked place stands on a tab of the sheet beside it. */}
            <span className="relative z-10 -mr-px flex w-[calc(100%-0.375rem)] justify-center self-end rounded-l-xl border border-r-0 border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] py-1.5 pr-1.5">
              <WorkspaceAvatar workspace={workspace} size={30} />
            </span>
            {marks}
          </div>
        )}
        <div className={cn(SHEET_CLASS, "my-2 min-w-0 rounded-xl px-2 py-2.5 @max-md:hidden", own && "ml-2")}>
          <b className="flex min-w-0 items-center gap-2 px-1.5 pb-2 font-display text-caption font-extrabold">
            {own ? <WorkspaceAvatar workspace={workspace} size={22} /> : null}
            <span className="truncate">{workspace.name}</span>
          </b>
          <div className="grid gap-2">
            {NAV.map((group, index) => (
              <div key={group[0]}>
                {group.map((key) => (
                  <span
                    key={key}
                    className={cn(
                      "block truncate rounded-md px-1.5 py-1 text-label text-[color:var(--aqt-fg-muted)]",
                      index === 0 && "bg-[color:var(--aqt-overlay-4)] font-semibold text-[color:var(--aqt-fg)]"
                    )}
                  >
                    {t(key)}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
        <div className="relative isolate flex min-w-0 flex-col gap-3.5 p-3.5 pt-5 @md:p-4 @md:pt-6">
          {picture ? (
            <span className="absolute inset-x-0 top-0 -z-10 h-32 opacity-35 [mask-image:linear-gradient(black,transparent)]">
              <Image src={picture} alt="" fill sizes="600px" className="object-cover" />
            </span>
          ) : null}
          <span className="flex min-w-0 items-center gap-3">
            <WorkspaceAvatar workspace={workspace} size={48} />
            <b
              className={cn(
                "min-w-0 truncate font-display text-title font-extrabold",
                example && "text-[color:var(--aqt-fg-dim)]"
              )}
            >
              {workspace.name}
            </b>
          </span>
          <span className="relative isolate flex min-h-0 flex-1 flex-col items-start justify-end gap-1.5 overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] p-3.5">
            {picture ? (
              <Image src={picture} alt="" fill sizes="600px" className="-z-10 object-cover" />
            ) : null}
            <span className="absolute inset-0 -z-10 bg-gradient-to-t from-[color:var(--aqt-bg)] via-[color:color-mix(in_srgb,var(--aqt-bg)_60%,transparent)] via-45% to-transparent" />
            <span className={GLASS_CLASS}>
              <TournamentStatusPill status={event.status}>{event.statusLabel}</TournamentStatusPill>
            </span>
            <b className="max-w-full truncate font-display text-heading font-extrabold">{event.title}</b>
            <span className="max-w-full truncate text-caption text-[color:var(--aqt-fg-muted)]">{event.line}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
