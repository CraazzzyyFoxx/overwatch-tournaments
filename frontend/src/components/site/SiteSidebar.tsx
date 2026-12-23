"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, Globe, Home, LayoutDashboard, LogIn, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import DivisionIcon from "@/components/DivisionIcon";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import { CommunityRail } from "@/components/site/CommunityRail";
import { SidebarNow, STATUS_COLOR, useActiveEvents } from "@/components/site/SidebarNow";
import { SidebarPlayer } from "@/components/site/SidebarPlayer";
import {
  NAV_GROUPS,
  NAV_LINKS,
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
  "group/row relative flex h-10 w-full items-center gap-3 rounded-lg px-3 font-display text-ui font-medium text-[color:var(--aqt-fg-muted)] outline-hidden transition-colors",
  "[&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:fill-[color:color-mix(in_srgb,currentColor_16%,transparent)] hover:bg-[color:var(--aqt-overlay-3)] hover:text-[color:var(--aqt-fg)]",
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
  // The page the reader is on: the same bar as the picked community's, and the light runs out from it.
  "before:absolute before:left-0 before:top-1/2 before:h-5 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-[color:var(--aqt-teal)] before:opacity-0 aria-[current=page]:before:opacity-100",
  "aria-[current=page]:bg-[linear-gradient(90deg,color-mix(in_srgb,var(--aqt-teal)_24%,transparent),color-mix(in_srgb,var(--aqt-teal)_8%,transparent))] aria-[current=page]:font-semibold aria-[current=page]:text-[color:var(--aqt-fg)] aria-[current=page]:[&_svg]:fill-[color:color-mix(in_srgb,var(--aqt-teal)_30%,transparent)] aria-[current=page]:[&_svg]:text-[color:var(--aqt-teal)]",
  // On the rail the name stands under the icon, and the icon alone is lit. The rail has no room to spare: eleven rows
  // share what a window leaves them beside the 262px of everything else.
  "group-data-[collapsible=icon]:h-[clamp(38px,calc((100svh-262px)/11),50px)] group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0.5 group-data-[collapsible=icon]:px-0.5 group-data-[collapsible=icon]:text-label group-data-[collapsible=icon]:before:hidden group-data-[collapsible=icon]:hover:bg-transparent group-data-[collapsible=icon]:aria-[current=page]:bg-none",
  // A short laptop window: every section stays in sight without scrolling.
  "[@media(max-height:919px)]:group-data-[state=expanded]:h-9"
);

/** Favourites listed in the sidebar; the rest live in the account settings. */
const FAVOURITES = 4;

/** Divisions whose crests a guest sees where a player's own ranks would stand. */
const GUEST_CRESTS = [1, 5, 10];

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
  return [
    ...NAV_GROUPS.map((group) => group.items.filter((item) => navItemAvailable(item, games))),
    // A community's own site has no list of the others.
    hostLockedWorkspaceId === null
      ? NAV_LINKS
      : NAV_LINKS.filter((item) => item.key !== "communities")
  ];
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
        <span className="flex shrink-0 items-center justify-center rounded-full transition-colors group-data-[collapsible=icon]:max-h-7 group-data-[collapsible=icon]:w-14 group-data-[collapsible=icon]:flex-1 group-data-[collapsible=icon]:group-hover/row:bg-[color:var(--aqt-overlay-3)] group-data-[collapsible=icon]:group-aria-[current=page]/row:bg-[color:color-mix(in_srgb,var(--aqt-teal)_22%,transparent)]">
          <Icon aria-hidden />
        </span>
        <span className={cn("min-w-0 truncate", short && "group-data-[collapsible=icon]:hidden")}>
          {label}
        </span>
        {short ? (
          <span className="hidden truncate group-data-[collapsible=icon]:block">{short}</span>
        ) : null}
        {/* How much is on behind this row; what it is, the page and the card below say. */}
        {signal ? (
          <span
            className="aqt-tnum ml-auto flex items-center gap-1.5 text-caption font-semibold group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:right-4 group-data-[collapsible=icon]:top-1.5"
            style={{ color: signal.color }}
          >
            <StatusDot pulse={signal.color === STATUS_COLOR.live} />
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
  const { favoritePlayers } = useFavoritePlayers();
  const events = useActiveEvents();
  const open = useSidebar().state === "expanded";
  const rail = open && !tenant;
  const short = (key: string) =>
    t.has(`nav.app.short.${key}` as never) ? t(`nav.app.short.${key}` as never) : undefined;

  return (
    <Sidebar
      collapsible="icon"
      className="z-50 [&>[data-sidebar=sidebar]]:bg-[color:var(--aqt-bg-2)]"
      gapClassName="max-2xl:!w-[var(--sidebar-width-icon)] in-data-room:!w-[var(--sidebar-width-icon)]"
    >
      <div className={cn("flex min-h-0 flex-1", rail && "bg-[color:var(--aqt-bg)]")}>
        {rail ? <CommunityRail /> : null}
        {/* The picked place lies over the rail as a sheet of its own. */}
        <div
          className={cn(
            "relative isolate flex min-w-0 flex-1 flex-col overflow-clip",
            rail &&
              "rounded-l-2xl border-l border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-bg-2)]"
          )}
        >
          <Ambience tenant={tenant} />
          <SidebarHeader className="gap-4 px-3 pb-3 pt-2.5 group-data-[collapsible=icon]:gap-3 group-data-[collapsible=icon]:px-2.5 group-data-[collapsible=icon]:pt-4">
            <Place tenant={tenant} />
            {open ? <GameSwitch /> : <ScopeTile />}
          </SidebarHeader>

          <SidebarContent className="gap-0 !overflow-y-auto overscroll-contain pb-3 pt-1 [container-type:size] [mask-image:linear-gradient(to_bottom,black_calc(100%-20px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <nav
              aria-label={t("nav.label")}
              className="flex flex-col gap-4 px-3 pb-4 group-data-[collapsible=icon]:gap-1.5 group-data-[collapsible=icon]:px-0.5 [@media(max-height:919px)]:gap-2.5 [@media(max-height:919px)]:pb-2"
            >
              {groups.map((items, index) => (
                <ul key={items[0]?.key ?? index} className="flex flex-col gap-0.5">
                  {index === 0 ? (
                    <NavRow
                      href="/"
                      icon={Home}
                      label={t("nav.app.home")}
                      active={pathname === "/"}
                    />
                  ) : null}
                  {items.map((item) => (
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
                  ))}
                </ul>
              ))}
            </nav>
            {favoritePlayers.length > 0 ? (
              <section
                aria-label={t("nav.app.favorites")}
                className="px-3 pb-3 group-data-[collapsible=icon]:hidden [@container(max-height:595px)]:hidden"
              >
                <p className="px-3 pb-1.5 pt-1 text-caption text-[color:var(--aqt-fg-dim)]">
                  {t("nav.app.favorites")}
                </p>
                {/* With less room left the names fold away before the people do. */}
                <ul className="flex flex-col [@container(max-height:703px)]:flex-row">
                  {favoritePlayers.slice(0, FAVOURITES).map((player) => (
                    <li key={player.id}>
                      <HoverPrefetchLink
                        href={`/users/${getPlayerSlug(player.name)}`}
                        className="flex h-9 items-center gap-2 rounded-lg px-2 text-body text-[color:var(--aqt-fg-muted)] outline-hidden transition-colors hover:bg-[color:var(--aqt-overlay-3)] hover:text-[color:var(--aqt-fg)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <PlayerAvatar
                          user={{ name: player.name, avatar_url: player.avatar_url ?? null }}
                          size={28}
                        />
                        <span className="min-w-0 truncate [@container(max-height:703px)]:sr-only">
                          {splitHandle(player.name).name}
                        </span>
                      </HoverPrefetchLink>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </SidebarContent>

          <SidebarNow />

          <SidebarFooter className="gap-1 px-3 pb-3 pt-0 group-data-[collapsible=icon]:px-1.5">
            {tenant ? (
              <a
                href={`https://${PLATFORM_ZONE}/communities`}
                title={t("nav.platformCommunities")}
                className={cn(NAV_ROW_CLASS, "group-data-[collapsible=icon]:hidden")}
              >
                <Globe aria-hidden />
                <span className="min-w-0 truncate">{t("nav.platformCommunities")}</span>
              </a>
            ) : null}
            <SidebarAccount />
          </SidebarFooter>
        </div>
      </div>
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
        className="mx-auto rounded-[10px] outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        {tenant ? (
          <WorkspaceAvatar workspace={tenant} size={38} />
        ) : (
          <Image
            src="/brand-mark.svg"
            alt=""
            width={38}
            height={38}
            className="size-[38px] rounded-[10px]"
          />
        )}
      </Link>
    );
  }
  return (
    <Link
      prefetch={false}
      href={community ? `/workspace/${community.slug}` : "/"}
      className="group/name flex h-14 min-w-0 items-center gap-3 rounded-lg px-3 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
          <span className="flex items-center gap-1 text-caption leading-tight text-[color:color-mix(in_srgb,var(--aqt-fg)_82%,transparent)] transition-colors group-hover/name:text-[color:var(--aqt-fg)]">
            {community ? t("nav.app.communityPage") : t("nav.allWorkspaces")}
            {community ? <ArrowRight aria-hidden className="size-3.5" /> : null}
          </span>
        )}
      </span>
    </Link>
  );
}

/**
 * What the header stands in: the place's own mark, cropped large at the corner the way a team page wears its crest, and
 * the light of its colours. A tenant's mark already stands whole beside its name, so there the light is alone.
 */
function Ambience({ tenant }: Readonly<{ tenant?: WorkspaceAvatarSource }>) {
  const { workspace } = useScopeControl();
  const picked = tenant ?? workspace;
  const crest = picked ? picked.icon_url : "/brand-mark.svg";
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-64 overflow-hidden bg-[radial-gradient(130%_100%_at_0%_0%,color-mix(in_srgb,var(--aqt-teal)_20%,transparent),transparent)] [mask-image:linear-gradient(to_bottom,black,transparent)]"
    >
      {picked?.icon_url ? (
        <span className="absolute inset-0 scale-150 opacity-45 blur-2xl saturate-200">
          <Image src={picked.icon_url} alt="" fill sizes="96px" className="object-cover" />
        </span>
      ) : null}
      {crest && !tenant ? (
        <span
          key={crest}
          className={cn(
            "absolute mix-blend-screen duration-300 group-data-[collapsible=icon]:hidden motion-safe:animate-in motion-safe:fade-in",
            picked
              ? // Faded towards the name, which has to read over any crest.
                "-right-11 -top-10 size-[10.5rem] opacity-85 [mask-composite:intersect] [mask-image:radial-gradient(closest-side,black_45%,transparent),linear-gradient(90deg,transparent_6%,black_56%)]"
              : // The brand's thin lines need the whole mark to be one: it stands beside the name, uncropped.
                "-right-5 -top-6 size-[8.75rem] opacity-70 [mask-image:radial-gradient(closest-side,black_50%,transparent)]"
          )}
        >
          <Image src={crest} alt="" fill sizes="168px" className="object-cover" />
        </span>
      ) : null}
      <span className="absolute inset-0 bg-gradient-to-r from-[color:color-mix(in_srgb,var(--aqt-bg-2)_60%,transparent)] from-35% to-transparent to-85% group-data-[collapsible=icon]:hidden" />
    </span>
  );
}

function SidebarAccount() {
  const t = useTranslations();
  const { user } = useAuthProfile();
  const signIn = useSignIn();
  const canAccessAdmin = useCanAccessAdminEntry();

  if (!user) {
    return (
      <>
        <div className="rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card-2)] p-3 group-data-[collapsible=icon]:hidden">
          <span
            aria-hidden
            className="mb-2 flex gap-1.5 empty:hidden [@media(max-height:960px)]:hidden"
          >
            {GUEST_CRESTS.map((division) => (
              <DivisionIcon key={division} division={division} className="size-9" />
            ))}
          </span>
          <p className="mb-2.5 text-caption text-[color:var(--aqt-fg-muted)] [@media(max-height:740px)]:hidden">
            {t("nav.app.guestSidebar")}
          </p>
          <div className="flex items-center gap-2">
            <Button type="button" className="flex-1" onClick={signIn}>
              {t("nav.login")}
            </Button>
            <LanguageSwitcher className="shrink-0" />
          </div>
        </div>
        <RowButton
          onClick={signIn}
          className={cn(
            NAV_ROW_CLASS,
            "hidden text-[color:var(--aqt-teal)] group-data-[collapsible=icon]:flex"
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
      <SidebarPlayer user={user} />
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
