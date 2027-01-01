"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CalendarClock, ChevronRight, LogIn, SlidersHorizontal, Trash2 } from "lucide-react";

import { DeleteMixDialog } from "@/app/balancer/mix/_components/DeleteMixDialog";
import { startText } from "@/app/balancer/mix/mix-activity";
import { PICKUP_TERMINAL_STATUSES } from "@/app/balancer/mix/pickup-lineup";
import { signupPostOf } from "@/app/balancer/mix/pickup-signup";
import { InlineEditText } from "@/components/kit/InlineEditText";
import { useBanPresetName } from "@/components/pick-ban/BanPresetSelect";
import { WorkspaceAvatar, type WorkspaceAvatarSource } from "@/components/workspace/WorkspaceAvatar";
import { useMixPresetClocks, useMixPresetPickers } from "@/hooks/useHeroBanPresets";
import { useFormatter } from "@/lib/datetime/client";
import { cn } from "@/lib/utils";
import type { CustomGame, MixSelfSignup } from "@/services/custom-game.service";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

/** Signup's dot: shut, open with new players in play, or open with the host ticking each. */
const SIGNUP_DOT: Record<MixSelfSignup, string> = {
  closed: "bg-[color:var(--aqt-fg-faint)]",
  pool: "bg-[color:var(--aqt-teal)]",
  benched: "bg-[color:var(--aqt-amber)]"
};

const TITLE_CLASS =
  "font-display text-title font-bold tracking-[-0.02em] text-[color:var(--aqt-fg)] md:text-headline";

type PickupMixHeaderProps = {
  /** Host or co-host, and not-terminal: the name becomes editable and every fact a way into the settings. */
  canWrite: boolean;
  game: CustomGame;
  /** The community running the mix; `null` when the reader may not see it. */
  community: WorkspaceAvatarSource | null;
  /** Resolve/reject so the editor knows whether to close. */
  onRename: (name: string) => Promise<unknown>;
  onOpenSettings: () => void;
  /** The way in for whoever is not in the mix yet; `null` when signup is not theirs to press. */
  join: { onJoin: () => void; pending: boolean } | null;
  /** A workspace admin who does not host the mix: the settings are closed to them, the delete is not. */
  onDeleteMix?: () => void;
  deleting?: boolean;
};

/**
 * The mix as an object, like a tournament or a community (DESIGN §6, "Page head, one object"), one step smaller: the
 * page under it is a tool. The community's mark, the name, one line of facts -- a host's own are chips into the settings,
 * where everything set once an evening lives -- and what there is to do: join, or open those settings.
 */
export function PickupMixHeader({
  canWrite,
  game,
  community,
  onRename,
  onOpenSettings,
  join,
  onDeleteMix,
  deleting = false
}: Readonly<PickupMixHeaderProps>) {
  const t = useTranslations("mixes.header");
  const tSelf = useTranslations("mixes.self");
  const tStage = useTranslations("mixes.stage");
  const tSettings = useTranslations("mixes.settings");
  const tStart = useTranslations("mixes.start");
  const format = useFormatter();
  const rules = useRulesSummary(game);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const over = PICKUP_TERMINAL_STATUSES[game.status] === true;
  const post = signupPostOf(game)?.status ?? null;
  const onOpen = canWrite ? onOpenSettings : undefined;

  return (
    // On a phone the mark, the name and the settings share a line and the facts get the full width under it: beside
    // the name a dated chip ran under the button.
    <header
      data-over-art=""
      className="flex flex-wrap items-center gap-x-4 gap-y-3 max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:gap-y-2.5"
    >
      {community ? (
        <WorkspaceAvatar workspace={community} size={60} className="max-md:!size-11 max-md:!rounded-xl" />
      ) : null}
      <div className="min-w-0 flex-1 max-sm:contents">
        <h1 className={cn("min-w-0 max-sm:col-start-2 max-sm:row-start-1", TITLE_CLASS)}>
          {canWrite ? (
            <InlineEditText
              value={game.name}
              label={t("nameLabel")}
              onSave={onRename}
              textClassName="whitespace-normal [overflow-wrap:anywhere]"
              inputClassName="h-9 max-w-md"
            />
          ) : (
            <span className="[overflow-wrap:anywhere]">{game.name}</span>
          )}
        </h1>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-caption text-[color:var(--aqt-fg-muted)] max-sm:col-span-full max-sm:mt-0 md:text-body">
          <span className="inline-flex min-w-0 flex-wrap items-center max-sm:w-full sm:mr-1">
            {community ? <Fact className="max-sm:hidden">{community.name}</Fact> : null}
            {game.host_display_name ? (
              <Fact className={cn(!over && "max-sm:after:content-none")}>
                {tStage("hostedBy", { name: game.host_display_name })}
              </Fact>
            ) : null}
            {over ? (
              <Fact className="max-sm:after:content-none">{t(game.status === "cancelled" ? "cancelled" : "over")}</Fact>
            ) : null}
            {onOpen ? null : <Fact className="max-sm:hidden">{rules}</Fact>}
          </span>
          {!over && (onOpen || game.starts_at) ? (
            <Setting
              onOpen={onOpen}
              className={cn(
                "max-w-full",
                // A long date breaks inside the chip rather than out of the page.
                onOpen && "h-auto min-h-8 whitespace-normal py-1 text-start",
                !game.starts_at && "max-sm:hidden"
              )}
            >
              <CalendarClock aria-hidden="true" className="size-4 shrink-0 text-[color:var(--aqt-teal)]" />
              <span className="inline-block first-letter:uppercase">
                {game.starts_at ? tStart("at", { date: startText(format, game.starts_at) }) : tStart("none")}
              </span>
            </Setting>
          ) : null}
          {over ? null : (
            <Setting onOpen={onOpen}>
              <StatusDot className={cn("size-1.5", SIGNUP_DOT[game.self_signup])} />
              {t(game.self_signup === "closed" ? "signupClosed" : "signupOpen")}
            </Setting>
          )}
          {onOpen ? (
            <>
              <Setting
                onOpen={onOpen}
                className={cn(
                  "max-sm:hidden",
                  (post === "failed" || post === "lost") && "text-[color:var(--aqt-rose-text)]"
                )}
              >
                {t(`discord.${post ?? "none"}`)}
              </Setting>
              <Setting onOpen={onOpen} className="max-sm:hidden">
                {rules}
              </Setting>
            </>
          ) : null}
        </div>
      </div>
      <div
        className={cn(
          "flex items-center gap-2 empty:hidden",
          // The host's two part on a phone: beside the name they would leave it a few letters a line.
          canWrite ? "max-sm:contents" : join ? "max-sm:col-span-full" : "max-sm:col-start-3 max-sm:row-start-1"
        )}
      >
        {join ? (
          <Button
            type="button"
            variant={canWrite ? "outline" : "default"}
            size="sm"
            disabled={join.pending}
            onClick={join.onJoin}
            className="max-sm:col-span-full max-sm:h-11 max-sm:flex-1"
          >
            {join.pending ? <Spinner /> : <LogIn aria-hidden="true" />}
            {tSelf("join")}
          </Button>
        ) : null}
        {canWrite ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenSettings}
            className="max-sm:col-start-3 max-sm:row-start-1 max-sm:w-10 max-sm:px-0"
          >
            <SlidersHorizontal aria-hidden="true" />
            <span className="max-sm:sr-only">{tSettings("open")}</span>
          </Button>
        ) : onDeleteMix ? (
          <>
            <IconTooltip control label={t("delete")}>
              <Button
                type="button"
                variant="ghost-destructive"
                size="icon-toolbar"
                disabled={deleting}
                aria-label={t("delete")}
                onClick={() => setDeleteOpen(true)}
              >
                {deleting ? <Spinner /> : <Trash2 aria-hidden="true" />}
              </Button>
            </IconTooltip>
            <DeleteMixDialog
              open={deleteOpen}
              onOpenChange={setDeleteOpen}
              name={game.name}
              deleting={deleting}
              onDeleteMix={onDeleteMix}
            />
          </>
        ) : null}
      </div>
    </header>
  );
}

/** One fact of the line, a dot after every fact but the last. */
function Fact({ className, children }: Readonly<{ className?: string; children: ReactNode }>) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center after:mx-2 after:text-[color:var(--aqt-fg-dim)] after:content-['·'] last:after:content-none",
        className
      )}
    >
      {children}
    </span>
  );
}

/** What the evening runs by: a host's chip opens the settings, everybody else reads it. */
function Setting({
  onOpen,
  className,
  children
}: Readonly<{ onOpen?: () => void; className?: string; children: ReactNode }>) {
  return onOpen ? (
    <Button type="button" variant="outline" size="sm" onClick={onOpen} className={cn("font-normal", className)}>
      {children}
      <ChevronRight aria-hidden="true" className="text-[color:var(--aqt-fg-dim)]" />
    </Button>
  ) : (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>{children}</span>
  );
}

/** What the next Start plays by, in words: the bans, then only what the host moved off its default. */
function useRulesSummary(game: CustomGame): string {
  const t = useTranslations("mixes.header");
  const tb = useTranslations("pickBan.mixBans");
  const banPresetName = useBanPresetName();
  const clocks = useMixPresetClocks(game.discipline, game.hero_ban_preset);
  const pickers = useMixPresetPickers(game.discipline, game.hero_ban_preset);
  return [
    banPresetName(game.hero_ban_preset),
    game.team_formation === "draft" ? t("formationDraft") : null,
    game.hero_ban_preset != null && game.hero_fearless ? tb("fearless") : null,
    // A clock only when it is the host's own and the preset takes such a step at all.
    clocks.ban !== undefined && game.hero_ban_seconds != null ? tb("banClock", { seconds: game.hero_ban_seconds }) : null,
    clocks.pick !== undefined && game.hero_pick_seconds != null
      ? tb("pickClock", { seconds: game.hero_pick_seconds })
      : null,
    // Who picks, only when it is not the default and the preset has player picks for it to change.
    pickers.turns && game.hero_free_order ? tb("freeOrder") : null,
    pickers.players && game.hero_captains_only ? tb("captainsOnly") : null
  ]
    .filter(Boolean)
    .join(" · ");
}
