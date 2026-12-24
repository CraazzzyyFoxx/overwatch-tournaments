"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Globe, Home, LayoutDashboard, LogIn, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import { CommunityRail, HollowCorner } from "@/components/site/CommunityRail";
import { SidebarNow, STATUS_COLOR, useActiveEvents } from "@/components/site/SidebarNow";
import { SidebarPlayer } from "@/components/site/SidebarPlayer";
import {
  COMMUNITIES,
  NAV_GROUPS,
  currentNavHref,
  navItemAvailable,
  type NavItem
} from "@/components/site/site-nav-groups";
import { useCanAccessAdminEntry } from "@/components/site/useCanAccessAdminEntry";
import Image from "@/components/ui/image";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  useSidebar
} from "@/components/ui/sidebar";
import { ACCOUNT_MENU_ITEM_CLASS, AccountMenuPanel } from "@/components/UserMenu";
import { GameSwitch, ScopeTile } from "@/components/workspace/ScopePill";
import { TrustedBadge } from "@/components/workspace/TrustedBadge";
import { useScopeControl } from "@/components/workspace/useScopeControl";
import {
  WorkspaceAvatar,
  type WorkspaceAvatarSource
} from "@/components/workspace/WorkspaceAvatar";
import { BRAND_NAME } from "@/config/site";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useDisciplines } from "@/hooks/useDisciplineMetadata";
import { useFavoritePlayers } from "@/hooks/useFavoritePlayers";
import { getCurrentPathForAuthRedirect } from "@/lib/auth/redirect";
import { getPlayerSlug, splitHandle } from "@/lib/player";
import { resolveWorkspaceAxis } from "@/lib/site/discipline-scope";
import { PLATFORM_ZONE } from "@/lib/site/host";
import { cn } from "@/lib/utils";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Popover, PopoverClose } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

const NAV_ROW_CLASS = cn(
  "group/row relative flex h-9.5 w-full items-center gap-3 rounded-lg px-3 font-display text-ui font-medium text-[color:var(--aqt-fg-muted)] outline-hidden transition-colors",
  "[&_svg]:size-[18px] [&_svg]:shrink-0 [&_svg]:stroke-[1.75] [&_svg]:text-[color:var(--aqt-fg-dim)] hover:bg-[color:var(--aqt-overlay-3)] hover:text-[color:var(--aqt-fg)]",
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
  "aria-[current=page]:bg-[color:var(--aqt-overlay-4)] aria-[current=page]:font-semibold aria-[current=page]:text-[color:var(--aqt-fg)] aria-[current=page]:[&_svg]:text-[color:var(--aqt-teal)]",
  // On the rail the name stands under the icon, and the icon alone is lit. The rail has no room to spare: eleven rows
  // share what a window leaves them beside the 237px of everything else.
  "group-data-[collapsible=icon]:h-[clamp(38px,calc((100svh-237px)/11),50px)] group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0.5 group-data-[collapsible=icon]:px-0.5 group-data-[collapsible=icon]:text-label group-data-[collapsible=icon]:hover:bg-transparent group-data-[collapsible=icon]:aria-[current=page]:bg-transparent group-data-[collapsible=icon]:[&_svg]:size-5",
  // A laptop window: the sections, the favourites and the tournament all stay in sight.
  "[@media(max-height:989px)]:group-data-[state=expanded]:h-8.5"
);

/**
 * Favourites listed in the sidebar, each with the room its row needs; the rest live in the account settings. A name
 * that does not fit is not shown at all: initials alone name nobody.
 */
const FAVOURITE_FITS = [
  "",
  "[@container(max-height:497px)]:hidden",
  "[@container(max-height:532px)]:hidden",
  "[@container(max-height:567px)]:hidden"
];

/** The nav groups offered for the viewed scope's games; shared with the phone's "More" sheet. */
export function useSiteNavGroups(): readonly (readonly NavItem[])[] {
  const hostLockedWorkspaceId = useWorkspaceStore((state) => state.hostLockedWorkspaceId);
  const statsScope = useWorkspaceStore((state) => state.statsScope);
  const currentWorkspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);
  const { data: games } = useDisciplines(
    resolveWorkspaceAxis({
      hostLockedWorkspaceId,
      ownerWorkspaceId: null,
      statsScope,
      currentWorkspaceId
    })
  );
  return NAV_GROUPS.map((group) =>
    group.items.filter(
      (item) =>
        navItemAvailable(item, games) &&
        // A community's own site has no list of the others.
        (item !== COMMUNITIES || hostLockedWorkspaceId === null)
    )
  );
}

export function useSignIn() {
  const openAuthModal = useAuthModalStore((state) => state.open);
  return () => openAuthModal(getCurrentPathForAuthRedirect(window.location));
}

/**
 * One destination. Open, it is an icon beside its name; on the rail the name moves under the icon and stays: a rail
 * of bare icons makes ten sections look like ten copies of the same grey mark.
 */
function NavRow({
  href,
  icon: Icon,
  label,
  short,
  active,
  signal
}: Readonly<{
  href: string;
  icon: LucideIcon;
  label: string;
  short?: string;
  active: boolean;
  signal?: { color: string; count: number };
}>) {
  return (
    <li>
      <HoverPrefetchLink
        href={href}
        aria-current={active ? "page" : undefined}
        className={NAV_ROW_CLASS}
      >
        <span className="flex shrink-0 items-center justify-center rounded-full transition-colors group-data-[collapsible=icon]:max-h-7 group-data-[collapsible=icon]:w-14 group-data-[collapsible=icon]:flex-1 group-data-[collapsible=icon]:group-hover/row:bg-[color:var(--aqt-overlay-3)] group-data-[collapsible=icon]:group-aria-[current=page]/row:bg-[color:var(--aqt-overlay-4)]">
          <Icon aria-hidden />
        </span>
        <span className={cn("min-w-0 truncate", short && "group-data-[collapsible=icon]:hidden")}>
          {label}
        </span>
        {short ? (
          <span className="hidden truncate group-data-[collapsible=icon]:block">{short}</span>
        ) : null}
        {/* How much is on behind this row; what it is, the page and the poster below say. */}
        {signal ? (
          <span
            className="aqt-tnum ml-auto flex items-center gap-1.5 text-caption font-semibold group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:right-4 group-data-[collapsible=icon]:top-1.5"
            style={{ color: signal.color }}
          >
            <StatusDot
              pulse={signal.color === STATUS_COLOR.live}
              className="hidden group-data-[collapsible=icon]:block"
            />
            <span className="group-data-[collapsible=icon]:hidden">{signal.count}</span>
          </span>
        ) : null}
      </HoverPrefetchLink>
    </li>
  );
}

export function SiteSidebar({ tenant }: Readonly<{ tenant?: WorkspaceAvatarSource }>) {
  const t = useTranslations();
  const pathname = usePathname() ?? "/";
  const current = currentNavHref(pathname);
  const groups = useSiteNavGroups();
  const { allPicked } = useScopeControl();
  const { favoritePlayers } = useFavoritePlayers();
  const events = useActiveEvents();
  const open = useSidebar().state === "expanded";
  const rail = open && !tenant;
  const short = (key: string) =>
    t.has(`nav.app.short.${key}` as never) ? t(`nav.app.short.${key}` as never) : undefined;

  return (
    <Sidebar
      collapsible="icon"
      // Beside the page it stands on the page's own ground; laid over the page it needs an edge.
      className="z-50 border-transparent max-2xl:group-data-[state=expanded]:border-[color:var(--aqt-border)] in-data-room:group-data-[state=expanded]:border-[color:var(--aqt-border)] [&>[data-sidebar=sidebar]]:bg-[color:var(--aqt-bg)]"
      gapClassName="max-2xl:!w-[var(--sidebar-width-icon)] in-data-room:!w-[var(--sidebar-width-icon)]"
    >
      <div className="flex min-h-0 flex-1">
        {rail ? <CommunityRail /> : null}
        {/* The picked place is a sheet of its own, clear of the window's edges; its tab reaches under the mark on the rail. */}
        <div
          className={cn(
            "relative isolate flex min-w-0 flex-1 flex-col overflow-clip",
            open &&
              "mr-2 mt-2 rounded-t-2xl border border-b-0 border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]",
            rail ? allPicked && "rounded-tl-none" : open && "ml-2"
          )}
        >
          {open ? <Ambience tenant={tenant} /> : null}
          <SidebarHeader className="gap-1.5 px-2 py-0 group-data-[collapsible=icon]:gap-3 group-data-[collapsible=icon]:px-2.5 group-data-[collapsible=icon]:pb-2 group-data-[collapsible=icon]:pt-4">
            <Place tenant={tenant} />
            {open ? <GameSwitch /> : <ScopeTile />}
          </SidebarHeader>

          <SidebarContent className="gap-0 !overflow-y-auto overscroll-contain pt-3 [container-type:size] [mask-image:linear-gradient(to_bottom,black_calc(100%-12px),transparent)] [scrollbar-width:none] group-data-[collapsible=icon]:pt-0 [&::-webkit-scrollbar]:hidden">
            <nav
              aria-label={t("nav.label")}
              className="flex flex-col gap-5 px-2 group-data-[collapsible=icon]:gap-2 group-data-[collapsible=icon]:px-0.5 [@media(max-height:989px)]:group-data-[state=expanded]:gap-3.5"
            >
              <ul>
                <NavRow href="/" icon={Home} label={t("nav.app.home")} active={pathname === "/"} />
              </ul>
              {groups.map((items) => (
                <ul
                  key={items[0]?.key}
                  className="flex flex-col gap-0.5 [@media(max-height:989px)]:gap-px"
                >
                  {items.map((item) =>
                    // The rail lists the communities itself, with the way to all of them after the last mark.
                    rail && item === COMMUNITIES ? null : (
                      <NavRow
                        key={item.key}
                        href={item.href}
                        icon={item.icon}
                        label={t(`nav.items.${item.key}.title` as Parameters<typeof t>[0])}
                        short={short(item.key)}
                        active={item.href === current}
                        signal={
                          item.href === "/tournaments" && events[0]
                            ? { color: STATUS_COLOR[events[0].variant], count: events.length }
                            : undefined
                        }
                      />
                    )
                  )}
                  {tenant && items === groups.at(-1) ? (
                    <li className="group-data-[collapsible=icon]:hidden">
                      <a
                        href={`https://${PLATFORM_ZONE}${COMMUNITIES.href}`}
                        title={t("nav.platformCommunities")}
                        className={NAV_ROW_CLASS}
                      >
                        <Globe aria-hidden />
                        <span className="min-w-0 truncate">{t("nav.platformCommunities")}</span>
                      </a>
                    </li>
                  ) : null}
                </ul>
              ))}
            </nav>
            {favoritePlayers.length > 0 ? (
              <section
                aria-label={t("nav.app.favorites")}
                className="px-2 pb-2 group-data-[collapsible=icon]:hidden [@container(max-height:462px)]:hidden"
              >
                <p className="px-3 pb-1 pt-3 text-label font-medium text-[color:var(--aqt-fg-dim)]">
                  {t("nav.app.favorites")}
                </p>
                <ul className="flex flex-col gap-0.5 [@media(max-height:989px)]:gap-px">
                  {favoritePlayers.slice(0, FAVOURITE_FITS.length).map((player, index) => (
                    <li key={player.id} className={FAVOURITE_FITS[index]}>
                      <HoverPrefetchLink
                        href={`/users/${getPlayerSlug(player.name)}`}
                        className="flex h-9.5 items-center gap-2.5 rounded-lg px-[9px] text-body font-medium text-[color:var(--aqt-fg-muted)] outline-hidden transition-colors hover:bg-[color:var(--aqt-overlay-3)] hover:text-[color:var(--aqt-fg)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [@media(max-height:989px)]:h-8.5"
                      >
                        <PlayerAvatar
                          user={{ name: player.name, avatar_url: player.avatar_url ?? null }}
                          size={24}
                        />
                        <span className="min-w-0 truncate">{splitHandle(player.name).name}</span>
                      </HoverPrefetchLink>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </SidebarContent>

          <SidebarNow />
        </div>
      </div>

      {/* The reader is the sheet's foot, as wide as both columns: one outline runs round the tab, the sheet and the foot. */}
      <SidebarFooter className="relative isolate px-2 pb-2 pt-0 group-data-[collapsible=icon]:px-1.5 group-data-[collapsible=icon]:pb-3">
        {rail ? <HollowCorner className="-top-3 left-15 -z-10" /> : null}
        <div
          className={cn(
            open &&
              "rounded-b-2xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]",
            rail && "rounded-tl-2xl"
          )}
        >
          <SidebarAccount rail={rail} />
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}

/**
 * Where the reader is, level with the rail's first mark: the platform, a tenant's community, or the community picked on
 * the rail, whose name leads to its page. The collapsed sidebar keeps the mark alone.
 */
function Place({ tenant }: Readonly<{ tenant?: WorkspaceAvatarSource }>) {
  const t = useTranslations();
  const open = useSidebar().state === "expanded";
  const { workspace } = useScopeControl();
  const community = tenant ? undefined : workspace;

  if (!open) {
    return (
      <Link
        prefetch={false}
        href="/"
        aria-label={tenant ? `${tenant.name}, ${t("common.homeLink")}` : t("common.homeLink")}
        className="mx-auto rounded-[11px] outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        {tenant ? (
          <WorkspaceAvatar workspace={tenant} size={44} />
        ) : (
          <Image
            src="/brand-mark.svg"
            alt=""
            width={44}
            height={44}
            className="size-11 rounded-[11px] border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card-2)]"
          />
        )}
      </Link>
    );
  }
  return (
    <Link
      prefetch={false}
      href={community ? `/workspace/${community.slug}` : "/"}
      className="group/name flex h-14.5 min-w-0 items-center gap-3 rounded-lg px-3 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {tenant ? <WorkspaceAvatar workspace={tenant} size={38} /> : null}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <b className="truncate font-display text-title font-extrabold leading-tight text-[color:var(--aqt-fg)]">
            {tenant?.name ?? community?.name ?? BRAND_NAME}
          </b>
          {community ? <TrustedBadge status={community.verification_status} /> : null}
        </span>
        {tenant ? null : (
          <span className="mt-0.5 block truncate text-caption leading-tight text-[color:var(--aqt-fg-muted)] transition-colors group-hover/name:text-[color:var(--aqt-fg)]">
            {community ? t("nav.app.communityPage") : t("nav.allWorkspaces")}
          </span>
        )}
      </span>
    </Link>
  );
}

/**
 * What the header of a community stands in: its own mark, cropped large at the corner the way a team page wears its
 * crest, and the light of its colours. A tenant's mark already stands whole beside its name, so there the light is
 * alone. The platform has none: its mark is on the tab beside its name.
 */
function Ambience({ tenant }: Readonly<{ tenant?: WorkspaceAvatarSource }>) {
  const { workspace } = useScopeControl();
  const icon = (tenant ?? workspace)?.icon_url;
  if (!icon) return null;
  return (
    <span
      key={icon}
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-64 overflow-hidden duration-300 motion-safe:animate-in motion-safe:fade-in"
    >
      <span className="absolute inset-0 opacity-40 [mask-image:linear-gradient(200deg,black,transparent_62%)]">
        <Image
          src={icon}
          alt=""
          fill
          sizes="96px"
          className="scale-150 object-cover blur-2xl saturate-200"
        />
      </span>
      {tenant ? null : (
        // Clear of the name, which has to read over any crest.
        <span className="absolute -right-11.5 -top-10 size-46 opacity-90 mix-blend-screen [mask-composite:intersect] [mask-image:radial-gradient(closest-side,black_46%,transparent),linear-gradient(90deg,transparent_22%,black_78%)]">
          <Image src={icon} alt="" fill sizes="184px" className="object-cover" />
        </span>
      )}
    </span>
  );
}

function SidebarAccount({ rail }: Readonly<{ rail: boolean }>) {
  const t = useTranslations();
  const { user } = useAuthProfile();
  const signIn = useSignIn();
  const canAccessAdmin = useCanAccessAdminEntry();

  if (!user) {
    return (
      <>
        <div className="flex h-15.5 items-center gap-2 px-3 group-data-[collapsible=icon]:hidden">
          <Button type="button" className="flex-1" onClick={signIn}>
            {t("nav.login")}
          </Button>
          <LanguageSwitcher className="shrink-0" />
        </div>
        <RowButton
          onClick={signIn}
          className={cn(
            NAV_ROW_CLASS,
            "hidden text-[color:var(--aqt-teal)] group-data-[collapsible=icon]:flex [&_svg]:text-[color:var(--aqt-teal)]"
          )}
        >
          <LogIn aria-hidden />
          <span className="min-w-0 truncate">{t("nav.login")}</span>
        </RowButton>
      </>
    );
  }

  return (
    <Popover>
      <SidebarPlayer user={user} rail={rail} />
      <AccountMenuPanel
        user={user}
        align="start"
        side="top"
        actions={
          canAccessAdmin ? (
            <PopoverClose asChild>
              <Link href="/admin" className={ACCOUNT_MENU_ITEM_CLASS}>
                <LayoutDashboard className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{t("nav.items.admin.title")}</span>
              </Link>
            </PopoverClose>
          ) : null
        }
      />
    </Popover>
  );
}
