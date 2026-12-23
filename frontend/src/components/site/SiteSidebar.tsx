"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, Globe, Home, LayoutDashboard, LogIn, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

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
  "relative flex h-10 w-full items-center gap-3 rounded-lg px-3 font-display text-ui font-medium text-[color:var(--aqt-fg-muted)] outline-hidden transition-colors",
  "[&>svg]:size-5 [&>svg]:shrink-0 hover:bg-[color:var(--aqt-overlay-3)] hover:text-[color:var(--aqt-fg)]",
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
  "aria-[current=page]:bg-[color:color-mix(in_srgb,var(--aqt-teal)_16%,transparent)] aria-[current=page]:font-semibold aria-[current=page]:text-[color:var(--aqt-fg)] aria-[current=page]:[&>svg]:fill-[color:color-mix(in_srgb,var(--aqt-teal)_28%,transparent)] aria-[current=page]:[&>svg]:text-[color:var(--aqt-teal)]",
  "group-data-[collapsible=icon]:h-[50px] group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-1 group-data-[collapsible=icon]:px-0.5 group-data-[collapsible=icon]:text-label",
  // A short laptop window: every section stays in sight without scrolling.
  "[@media(max-height:800px)]:!h-9 [@media(max-height:800px)]:group-data-[collapsible=icon]:!h-[44px] [@media(max-height:800px)]:group-data-[collapsible=icon]:gap-0.5"
);

/** Favourites listed in the sidebar; the rest live in the account settings. */
const FAVOURITES = 4;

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
  signal?: string;
}>) {
  return (
    <li>
      <HoverPrefetchLink
        href={href}
        aria-current={active ? "page" : undefined}
        className={NAV_ROW_CLASS}
      >
        <Icon aria-hidden />
        <span className={cn("min-w-0 truncate", short && "group-data-[collapsible=icon]:hidden")}>
          {label}
        </span>
        {short ? (
          <span className="hidden truncate group-data-[collapsible=icon]:block">{short}</span>
        ) : null}
        {/* Something is on behind this row; what it is, the page and the card below say. */}
        {signal ? (
          <span
            className="ml-auto flex group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:right-4 group-data-[collapsible=icon]:top-2"
            style={{ color: signal }}
          >
            <StatusDot pulse={signal === STATUS_COLOR.live} />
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
  const event = useActiveEvents()[0];
  const open = useSidebar().state === "expanded";
  const short = (key: string) =>
    t.has(`nav.app.short.${key}` as never) ? t(`nav.app.short.${key}` as never) : undefined;

  return (
    <Sidebar
      collapsible="icon"
      className="z-50 [&>[data-sidebar=sidebar]]:bg-[color:var(--aqt-bg-2)]"
      gapClassName="max-2xl:!w-[var(--sidebar-width-icon)] in-data-room:!w-[var(--sidebar-width-icon)]"
    >
      <div className="flex min-h-0 flex-1">
        {open && !tenant ? <CommunityRail /> : null}
        <div className="relative isolate flex min-w-0 flex-1 flex-col">
          <Ambience tenant={tenant} />
          <SidebarHeader className="gap-3 px-3 pb-3 pt-2.5 group-data-[collapsible=icon]:px-2.5 group-data-[collapsible=icon]:pt-4">
            <Place tenant={tenant} />
            {open ? <GameSwitch /> : <ScopeTile />}
          </SidebarHeader>

          <SidebarContent className="gap-0 !overflow-y-auto pb-3 pt-1 [mask-image:linear-gradient(to_bottom,black_calc(100%-20px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <nav
              aria-label={t("nav.label")}
              className="flex flex-col gap-4 px-3 pb-4 group-data-[collapsible=icon]:gap-1.5 group-data-[collapsible=icon]:px-0.5 [@media(max-height:800px)]:gap-2.5 [@media(max-height:800px)]:pb-2"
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
                        item.href === "/tournaments" && event
                          ? STATUS_COLOR[event.variant]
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
                className="px-3 pb-3 group-data-[collapsible=icon]:hidden [@media(max-height:860px)]:hidden"
              >
                <p className="px-3 pb-1.5 pt-1 text-caption text-[color:var(--aqt-fg-dim)]">
                  {t("nav.app.favorites")}
                </p>
                {/* A shorter window folds the names away before it drops the people. */}
                <ul className="flex flex-col [@media(max-height:960px)]:flex-row">
                  {favoritePlayers.slice(0, FAVOURITES).map((player) => (
                    <li key={player.id}>
                      <HoverPrefetchLink
                        href={`/users/${getPlayerSlug(player.name)}`}
                        className="flex h-9 items-center gap-3 rounded-lg px-2 text-body text-[color:var(--aqt-fg-muted)] outline-hidden transition-colors hover:bg-[color:var(--aqt-overlay-3)] hover:text-[color:var(--aqt-fg)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <PlayerAvatar
                          user={{ name: player.name, avatar_url: player.avatar_url ?? null }}
                          size={28}
                        />
                        <span className="min-w-0 truncate [@media(max-height:960px)]:sr-only">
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
          <span className="flex items-center gap-1 text-caption leading-tight text-[color:var(--aqt-fg-muted)] transition-colors group-hover/name:text-[color:var(--aqt-fg)]">
            {community ? t("nav.app.communityPage") : t("nav.allWorkspaces")}
            {community ? <ArrowRight aria-hidden className="size-3.5" /> : null}
          </span>
        )}
      </span>
    </Link>
  );
}

/** The light the sidebar stands in: the picked community's own mark, enlarged past recognition, or the brand's teal. */
function Ambience({ tenant }: Readonly<{ tenant?: WorkspaceAvatarSource }>) {
  const picked = useWorkspaceStore((state) =>
    state.statsScope === "workspace"
      ? state.workspaces.find((item) => item.id === state.currentWorkspaceId)
      : undefined
  );
  const mark = (tenant ?? picked)?.icon_url;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-64 overflow-hidden bg-[radial-gradient(130%_100%_at_0%_0%,color-mix(in_srgb,var(--aqt-teal)_20%,transparent),transparent)] [mask-image:linear-gradient(to_bottom,black,transparent)]"
    >
      {mark ? (
        <span className="absolute inset-0 scale-150 opacity-40 blur-2xl saturate-150">
          <Image src={mark} alt="" fill sizes="96px" className="object-cover" />
        </span>
      ) : null}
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
        <div className="rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card-2)] p-3 group-data-[collapsible=icon]:hidden">
          <p className="text-caption text-[color:var(--aqt-fg-muted)]">
            {t("nav.app.guestSidebar")}
          </p>
          <div className="mt-2.5 flex items-center gap-2">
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
