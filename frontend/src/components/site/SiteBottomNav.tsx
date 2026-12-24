"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Home,
  LayoutDashboard,
  LogIn,
  LogOut,
  Menu,
  Search,
  Settings,
  Trophy,
  Users,
  type LucideIcon
} from "lucide-react";
import { useTranslations } from "next-intl";

import LanguageSwitcher from "@/components/LanguageSwitcher";
import { PlayerAvatar } from "@/components/PlayerAvatar";
import { useSitePaletteOpen } from "@/components/site/shell-store";
import { useSignIn, useSiteNavGroups } from "@/components/site/SiteSidebar";
import { currentNavHref } from "@/components/site/site-nav-groups";
import { useCanAccessAdminEntry } from "@/components/site/useCanAccessAdminEntry";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useSignOut } from "@/components/UserMenu";
import type { WorkspaceAvatarSource } from "@/components/workspace/WorkspaceAvatar";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { getAuthProfileHref } from "@/lib/auth/profile-links";
import { cn } from "@/lib/utils";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";

const TAB_CLASS =
  "flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-none px-1 text-label font-medium text-[color:var(--aqt-fg-dim)] " +
  "outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring " +
  "[&>svg]:h-7 [&>svg]:w-12 [&>svg]:rounded-full [&>svg]:p-1 [&>svg]:transition-colors aria-[current=page]:[&>svg]:bg-[color:color-mix(in_srgb,var(--aqt-teal)_20%,transparent)] " +
  "aria-[current=page]:text-[color:var(--aqt-teal)] aria-expanded:text-[color:var(--aqt-fg)] hover:bg-transparent";
const ROW_CLASS =
  "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-ui text-[color:var(--aqt-fg)] outline-hidden " +
  "hover:bg-[color:var(--aqt-overlay-3)] focus-visible:bg-[color:var(--aqt-overlay-3)] aria-[current=page]:text-[color:var(--aqt-teal)] [&_svg]:size-[18px]";

/** Reachable from the bar itself, so the sheet leaves them out. */
const ON_BAR = ["/tournaments", "/users"];

export function SiteBottomNav({ tenant }: Readonly<{ tenant?: WorkspaceAvatarSource }>) {
  const t = useTranslations();
  const pathname = usePathname() ?? "/";
  const current = currentNavHref(pathname);
  const openPalette = useSitePaletteOpen((state) => state.setOpen);
  const canAccessAdmin = useCanAccessAdminEntry();
  const { user } = useAuthProfile();
  const signOut = useSignOut();
  const [more, setMore] = useState(false);
  const moreItems = useSiteNavGroups()
    .flat()
    .filter((item) => !ON_BAR.includes(item.href));

  const tab = (href: string, Icon: LucideIcon, label: string, active: boolean) => (
    <Link
      href={href}
      prefetch={false}
      aria-current={active ? "page" : undefined}
      className={TAB_CLASS}
    >
      <Icon aria-hidden />
      <span className="max-w-full truncate">{label}</span>
    </Link>
  );

  return (
    <>
      <nav
        data-bottom-nav=""
        aria-label={t("nav.label")}
        className="fixed inset-x-0 bottom-0 z-[46] flex h-[var(--aqt-bottom-nav-h)] border-t border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {tab("/", Home, t("nav.app.home"), pathname === "/")}
        {tab("/tournaments", Trophy, t("nav.items.tournaments.title"), current === "/tournaments")}
        <RowButton className={TAB_CLASS} onClick={() => openPalette(true)}>
          <Search aria-hidden />
          <span className="max-w-full truncate">{t("nav.app.search")}</span>
        </RowButton>
        {tab("/users", Users, t("nav.items.users.title"), current === "/users")}
        <RowButton
          className={TAB_CLASS}
          aria-expanded={more}
          aria-current={moreItems.some((item) => item.href === current) ? "page" : undefined}
          onClick={() => setMore(true)}
        >
          <Menu aria-hidden />
          <span className="max-w-full truncate">{t("nav.app.more")}</span>
        </RowButton>
      </nav>

      <Sheet open={more} onOpenChange={setMore}>
        <SheetContent
          side="bottom"
          aria-describedby={undefined}
          className="gap-0 rounded-t-2xl p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
        >
          <SheetTitle className="px-3 pb-2 pt-2 text-heading">{t("nav.app.more")}</SheetTitle>
          <MoreAccount onDone={() => setMore(false)} />
          {canAccessAdmin ? (
            <SheetClose asChild>
              <Link href="/admin" prefetch={false} className={ROW_CLASS}>
                <LayoutDashboard aria-hidden className="shrink-0 text-[color:var(--aqt-fg-dim)]" />
                <span className="min-w-0 flex-1 truncate">{t("nav.items.admin.title")}</span>
              </Link>
            </SheetClose>
          ) : null}
          <Separator className="my-1.5" />
          <div className="grid grid-cols-1 gap-0.5">
            {moreItems.map((item) => (
              <SheetClose asChild key={item.key}>
                <Link
                  href={item.href}
                  prefetch={false}
                  aria-current={item.href === current ? "page" : undefined}
                  className={ROW_CLASS}
                >
                  <item.icon aria-hidden className="shrink-0 text-[color:var(--aqt-fg-dim)]" />
                  <span className="min-w-0 flex-1 truncate">
                    {t(`nav.items.${item.key}.title` as Parameters<typeof t>[0])}
                  </span>
                </Link>
              </SheetClose>
            ))}
          </div>
          <Separator className="my-1.5" />
          <div className="flex items-center justify-between gap-3 px-3 py-1.5">
            <span className="text-body text-[color:var(--aqt-fg-dim)]">{t("common.language")}</span>
            <LanguageSwitcher />
          </div>
          {tenant ? null : (
            <SheetClose asChild>
              <Link
                href="/get-workspace"
                prefetch={false}
                className={cn(ROW_CLASS, "text-[color:var(--aqt-fg-muted)]")}
              >
                {t("nav.createWorkspace")}
              </Link>
            </SheetClose>
          )}
          {user ? (
            <RowButton
              className={cn(ROW_CLASS, "text-[color:var(--aqt-fg-muted)]")}
              onClick={signOut}
            >
              <LogOut aria-hidden className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t("common.logout")}</span>
            </RowButton>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** Who is signed in, with the way to their profile and settings; a guest gets the sign-in row. */
function MoreAccount({ onDone }: Readonly<{ onDone: () => void }>) {
  const t = useTranslations();
  const { user } = useAuthProfile();
  const signIn = useSignIn();
  const openSettings = useAccountSettingsModalStore((state) => state.open);
  const profileHref = getAuthProfileHref(user);

  if (!user) {
    return (
      <RowButton
        className={ROW_CLASS}
        onClick={() => {
          onDone();
          signIn();
        }}
      >
        <LogIn aria-hidden className="shrink-0 text-[color:var(--aqt-teal)]" />
        <span className="font-semibold">{t("nav.login")}</span>
      </RowButton>
    );
  }

  const identity = (
    <>
      <PlayerAvatar user={{ name: user.username, avatar_url: user.avatarUrl ?? null }} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{user.username}</span>
        {profileHref ? (
          <span className="block text-caption text-[color:var(--aqt-fg-dim)]">
            {t("nav.account.myProfile")}
          </span>
        ) : null}
      </span>
    </>
  );
  return (
    <div className="flex items-center gap-1">
      {profileHref ? (
        <Link
          href={profileHref}
          onClick={onDone}
          className={cn(ROW_CLASS, "min-w-0 flex-1 py-1.5")}
        >
          {identity}
        </Link>
      ) : (
        <div className={cn(ROW_CLASS, "min-w-0 flex-1 py-1.5")}>{identity}</div>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t("common.accountSettings")}
        onClick={() => {
          onDone();
          openSettings();
        }}
      >
        <Settings aria-hidden />
      </Button>
    </div>
  );
}
