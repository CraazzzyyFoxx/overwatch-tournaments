"use client";

import { useId, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowUpRight, Check, ChevronsUpDown, Gamepad2, Globe, Lock, Plus, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { Separator } from "@/components/ui/separator";
import { GameMark } from "@/components/workspace/GameMark";
import { useScopePillOpen } from "@/components/workspace/scope-pill-store";
import { useScopeControl, type ScopeControl } from "@/components/workspace/useScopeControl";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { ALL_DISCIPLINES } from "@/lib/site/discipline-scope";
import { cn } from "@/lib/utils";
import type { WorkspaceListItem } from "@/types/workspace.types";

type OwnerKind = "tournament" | "match" | "encounter" | "draft" | "scrim" | "mix" | "rule";

/** Which object fixes the game on an owner page, by route (copy `common.discipline.ownerLock.*`). */
const OWNER_KINDS: readonly (readonly [string, OwnerKind])[] = [
  ["/achievements/", "rule"],
  ["/encounters/", "encounter"],
  ["/matches/", "match"],
  ["/draft/", "draft"],
  ["/scrims/", "scrim"],
  ["/balancer/mix/", "mix"]
];

const ownerKindOf = (pathname: string): OwnerKind =>
  OWNER_KINDS.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? "tournament";

/** A popover row; `RowButton` rows already bring the reset, full width, focus ring and disabled fade. */
const MENU_ROW_CLASS =
  "flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-body text-[color:var(--aqt-fg)] " +
  "hover:bg-[color:var(--aqt-overlay-3)] aria-[pressed=true]:bg-[color:var(--aqt-overlay-2)] " +
  "disabled:cursor-not-allowed disabled:hover:bg-transparent";
const MENU_LINK_CLASS = cn(
  MENU_ROW_CLASS,
  "w-full outline-hidden transition-colors focus-visible:bg-[color:var(--aqt-overlay-3)] focus-visible:shadow-[inset_0_0_0_2px_var(--aqt-teal)]"
);
const NOTE_CLASS = "px-2.5 py-1.5 text-caption text-[color:var(--aqt-fg-dim)]";

function SymbolMark({ icon: Icon }: Readonly<{ icon: LucideIcon }>) {
  return (
    <span
      aria-hidden
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-[color:color-mix(in_srgb,var(--aqt-teal)_28%,transparent)] bg-[color:color-mix(in_srgb,var(--aqt-teal)_14%,var(--aqt-card))] text-[color:var(--aqt-teal)]"
    >
      <Icon className="size-3.5" />
    </span>
  );
}

/** "All communities", drawn as the communities themselves: the first four marks in one tile. */
function CommunitiesMark({ workspaces }: Readonly<{ workspaces: readonly WorkspaceListItem[] }>) {
  return (
    <span aria-hidden className="grid size-[38px] grid-cols-2 content-center justify-center gap-0.5">
      {workspaces.slice(0, 4).map((item) => (
        <WorkspaceAvatar key={item.id} workspace={item} size={18} />
      ))}
    </span>
  );
}

const visibleScope = (scope: ScopeControl, all: string) =>
  [scope.tenant ? null : (scope.workspace?.name ?? all), scope.showsGame ? scope.gameLabel : null]
    .filter(Boolean)
    .join(" · ");

/**
 * The phone's "Community · Game" scope control (spec §3). A community pick keeps it open (the games
 * follow the new area); a game pick closes it. The saved game is never rewritten here except by a game pick.
 * The admin has none: its community switcher is the account menu, its game a per-page filter.
 */
export function ScopePill() {
  const t = useTranslations();
  const scope = useScopeControl();
  const { tenant, workspace, pill, checked, showsGame } = scope;
  // A tenant's community is the brand: with one game (or none) there is nothing to pick, owner pages included.
  if (
    scope.routeClass === "platform" ||
    (!tenant && scope.workspaces.length === 0) ||
    (tenant && scope.enabledGames.length <= 1)
  ) {
    return null;
  }
  return (
    <ScopeMenu scope={scope} communities={!tenant}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        // The visible text leads the accessible name (label-in-name).
        aria-label={`${visibleScope(scope, t("nav.allWorkspaces"))} ${t("common.discipline.scopeSuffix")}`}
        className={cn(
          "min-w-0 max-w-[340px] justify-start gap-2 rounded-[9px] pl-1.5 pr-2 [&_svg]:size-3.5",
          "bg-[color:var(--aqt-overlay-1)] data-[state=open]:bg-[color:var(--aqt-overlay-3)]"
        )}
      >
        {tenant ? null : (
          <>
            {workspace ? <WorkspaceAvatar workspace={workspace} size={24} /> : <SymbolMark icon={Globe} />}
            <span className="hidden min-w-0 truncate text-left sm:block">{workspace?.name ?? t("nav.allWorkspaces")}</span>
          </>
        )}
        {showsGame ? (
          <span
            data-dimmed={pill.kind === "dimmed" || undefined}
            className="flex min-w-0 items-center gap-1.5 data-[dimmed]:opacity-50"
          >
            {tenant ? null : (
              <span aria-hidden className="hidden text-[color:var(--aqt-fg-faint)] sm:inline">
                ·
              </span>
            )}
            {checked ? <GameMark discipline={scope.markOf(checked)} size={24} decorative /> : <SymbolMark icon={Gamepad2} />}
            <span className="hidden min-w-0 truncate text-left sm:block">{scope.gameLabel}</span>
            {scope.locked ? <Lock className="size-3 shrink-0 text-[color:var(--aqt-fg-dim)]" aria-hidden /> : null}
          </span>
        ) : null}
        <ChevronsUpDown className="size-3.5 shrink-0 text-[color:var(--aqt-fg-dim)]" aria-hidden />
      </Button>
    </ScopeMenu>
  );
}

/** The collapsed sidebar's scope: the picked community's mark, or all of them, with the game in its corner. */
export function ScopeTile() {
  const t = useTranslations();
  const scope = useScopeControl();
  const { tenant, workspace, checked } = scope;
  if (tenant ? scope.enabledGames.length <= 1 : scope.workspaces.length === 0) return null;
  const visible = visibleScope(scope, t("nav.allWorkspaces"));
  return (
    <ScopeMenu scope={scope} communities={!tenant}>
      <RowButton
        aria-label={`${visible} ${t("common.discipline.scopeSuffix")}`}
        title={visible}
        className="mx-auto flex size-14 items-center justify-center rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:color-mix(in_srgb,var(--aqt-card-2)_80%,transparent)] transition-colors hover:border-[color:var(--aqt-border-3)] data-[state=open]:border-[color:var(--aqt-border-3)]"
      >
        <span className="relative">
          {workspace ? <WorkspaceAvatar workspace={workspace} size={38} /> : <CommunitiesMark workspaces={scope.workspaces} />}
          {checked ? (
            <span className="absolute -bottom-1 -right-1 rounded-md bg-[color:var(--aqt-card-2)] p-0.5">
              <GameMark discipline={scope.markOf(checked)} size={16} decorative />
            </span>
          ) : null}
        </span>
      </RowButton>
    </ScopeMenu>
  );
}

/**
 * The border takes one of the 12px, so the mark and the name stand over the navigation's icons and names. Frosted: the
 * community's crest runs under it.
 */
const SWITCH_CLASS =
  "flex h-10 w-full items-center gap-3 rounded-lg border border-[color:var(--aqt-border-2)] bg-[color:color-mix(in_srgb,var(--aqt-card-2)_62%,transparent)] px-[11px] text-body font-medium text-[color:var(--aqt-fg)] backdrop-blur-md";

/**
 * The open sidebar's game: the communities have their own rail there, so this row and its menu are the game's alone.
 * A community with one game keeps the row, without a menu: the navigation under it stays where it was.
 */
export function GameSwitch() {
  const scope = useScopeControl();
  const { enabledGames, checked, locked } = scope;
  const only = enabledGames.length === 1 ? enabledGames[0] : null;
  if (scope.tenant && enabledGames.length <= 1) return null;
  // One game, or a page that reads none: the row states it, there is nothing to open.
  if (!scope.showsGame) {
    const shown = only ?? (checked ? scope.markOf(checked) : null);
    return (
      <p className={cn(SWITCH_CLASS, "border-[color:var(--aqt-overlay-border)] text-[color:var(--aqt-fg-muted)]")}>
        {shown ? <GameMark discipline={shown} size={20} decorative /> : <Gamepad2 aria-hidden className="size-5 shrink-0" />}
        <span className="min-w-0 truncate">{shown?.name ?? scope.gameLabel}</span>
      </p>
    );
  }
  return (
    <ScopeMenu scope={scope} communities={false}>
      <RowButton
        className={cn(
          SWITCH_CLASS,
          "transition-colors hover:border-[color:var(--aqt-border-3)] hover:bg-[color:color-mix(in_srgb,var(--aqt-card-2)_85%,transparent)] data-[state=open]:border-[color:var(--aqt-border-3)]"
        )}
      >
        {checked ? (
          <GameMark discipline={scope.markOf(checked)} size={20} decorative />
        ) : (
          <Gamepad2 aria-hidden className="size-5 shrink-0 text-[color:var(--aqt-fg-muted)]" />
        )}
        <span className={cn("min-w-0 flex-1 truncate", scope.gamesDisabled && !locked && "opacity-60")}>{scope.gameLabel}</span>
        {/* "All games" shows which: a few of them by their own marks. */}
        {checked ? null : (
          <span aria-hidden className="-mx-1 flex shrink-0 -space-x-1.5">
            {enabledGames
              .filter((game) => game.icon)
              .slice(0, 3)
              .map((game) => (
                <span
                  key={game.code}
                  className="flex size-5.5 items-center justify-center rounded-full border-2 border-[color:var(--aqt-card-2)] bg-[color:var(--aqt-bg)]"
                >
                  <GameMark discipline={game} size={14} decorative />
                </span>
              ))}
          </span>
        )}
        {locked ? (
          <Lock className="size-3.5 shrink-0 text-[color:var(--aqt-fg-dim)]" aria-hidden />
        ) : (
          <ChevronsUpDown className="size-4 shrink-0 text-[color:var(--aqt-fg-dim)]" aria-hidden />
        )}
      </RowButton>
    </ScopeMenu>
  );
}

/** The menu behind each of them: the communities (where nothing else on screen lists them) and the area's games. */
function ScopeMenu({
  scope,
  communities,
  children
}: Readonly<{ scope: ScopeControl; communities: boolean; children: ReactNode }>) {
  const t = useTranslations();
  const pathname = usePathname();
  const communitiesId = useId();
  const gamesId = useId();
  const open = useScopePillOpen((state) => state.open);
  const setOpen = useScopePillOpen((state) => state.setOpen);
  const { workspace, entityWorkspace, showsGame, checked, locked, gamesDisabled, outOfArea } = scope;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        collisionPadding={12}
        aria-label={t("nav.viewingScope")}
        className={cn("w-[280px] max-w-[calc(100vw-24px)] p-1.5", communities && showsGame && "sm:w-[540px]")}
      >
        <div className={cn("grid gap-1.5", communities && showsGame && "sm:grid-cols-2")}>
          {communities ? (
            <div role="group" aria-labelledby={communitiesId}>
              <Eyebrow as="p" id={communitiesId} className="px-2.5 pb-1.5 pt-2">
                {t("nav.workspaces")}
              </Eyebrow>
              <RowButton onClick={scope.pickAll} aria-pressed={scope.allPicked} className={MENU_ROW_CLASS}>
                <SymbolMark icon={Globe} />
                <span className="min-w-0 flex-1 truncate">{t("nav.allWorkspaces")}</span>
                {scope.allPicked ? <Check className="size-4 shrink-0" aria-hidden /> : null}
              </RowButton>
              {scope.workspaces.map((item) => {
                const isCurrent = item.id === scope.pickedId;
                // The address shown to people: a verified custom domain only.
                const host = item.custom_domain && item.custom_domain_verified_at ? item.custom_domain : null;
                return (
                  <RowButton
                    key={item.id}
                    onClick={() => scope.pickWorkspace(item)}
                    aria-pressed={isCurrent}
                    className={MENU_ROW_CLASS}
                  >
                    <WorkspaceAvatar workspace={item} size={24} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.name}</span>
                      {host ? (
                        <span className="block truncate text-caption text-[color:var(--aqt-fg-dim)]">{host}</span>
                      ) : null}
                    </span>
                    {isCurrent ? <Check className="size-4 shrink-0" aria-hidden /> : null}
                  </RowButton>
                );
              })}
              {entityWorkspace ? (
                <p className={NOTE_CLASS}>{t("nav.entityCommunity", { name: entityWorkspace.name })}</p>
              ) : null}
            </div>
          ) : null}
          {showsGame ? (
            <div role="group" aria-labelledby={gamesId}>
              <Eyebrow as="p" id={gamesId} className="px-2.5 pb-1.5 pt-2">
                {t("common.discipline.select")}
              </Eyebrow>
              <RowButton
                disabled={gamesDisabled}
                onClick={() => scope.pickGame(ALL_DISCIPLINES)}
                aria-pressed={checked === null}
                className={MENU_ROW_CLASS}
              >
                <SymbolMark icon={Gamepad2} />
                <span className="min-w-0 flex-1 truncate">{t("common.discipline.all")}</span>
                {checked === null ? <Check className="size-4 shrink-0" aria-hidden /> : null}
              </RowButton>
              {scope.enabledGames.map((item) => (
                <RowButton
                  key={item.code}
                  disabled={gamesDisabled}
                  onClick={() => scope.pickGame(item.code)}
                  aria-pressed={checked === item.code}
                  className={MENU_ROW_CLASS}
                >
                  <GameMark discipline={item} size={24} decorative />
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  {checked === item.code ? <Check className="size-4 shrink-0" aria-hidden /> : null}
                </RowButton>
              ))}
              {locked && checked ? (
                <p className={NOTE_CLASS}>
                  {t(`common.discipline.ownerLock.${ownerKindOf(pathname)}`, { game: scope.markOf(checked).name })}
                </p>
              ) : null}
              {scope.pageClass === "none" ? <p className={NOTE_CLASS}>{t("common.discipline.noneNote")}</p> : null}
              {outOfArea ? <p className={NOTE_CLASS}>{t("common.discipline.areaNote", { game: outOfArea })}</p> : null}
            </div>
          ) : null}
        </div>
        {communities ? (
          <>
            <Separator className="my-1.5" />
            {workspace ? (
              <Link
                href={`/workspace/${workspace.slug}`}
                prefetch={false}
                onClick={() => setOpen(false)}
                className={MENU_LINK_CLASS}
              >
                <ArrowUpRight className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">{t("nav.openWorkspace")}</span>
              </Link>
            ) : null}
            <Link
              href="/get-workspace"
              onClick={() => setOpen(false)}
              className={cn(MENU_LINK_CLASS, "text-[color:var(--aqt-fg-muted)]")}
            >
              <Plus className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{t("nav.createWorkspace")}</span>
            </Link>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
