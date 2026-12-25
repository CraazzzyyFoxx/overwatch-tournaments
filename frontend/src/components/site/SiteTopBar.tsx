"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronLeft, LogIn, Search } from "lucide-react";
import { useTranslations } from "next-intl";

import ActiveEvents from "@/components/ActiveEvents";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { useSitePaletteOpen } from "@/components/site/shell-store";
import { useSignIn } from "@/components/site/SiteSidebar";
import { NAV_GROUPS, currentNavHref } from "@/components/site/site-nav-groups";
import Image from "@/components/ui/image";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { ScopePill } from "@/components/workspace/ScopePill";
import {
  WorkspaceAvatar,
  type WorkspaceAvatarSource
} from "@/components/workspace/WorkspaceAvatar";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { cn } from "@/lib/utils";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

/**
 * The page's own title once its `h1` has scrolled under the bar, else `null`: the bar names the page only while the
 * page itself no longer does. Follows an `h1` that mounts late (skeletons, streamed sections).
 */
function useScrolledTitle(pathname: string): string | null {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    const main = document.getElementById("main-content");
    if (!main) return;
    let heading: Element | null = null;
    let seen: IntersectionObserver | undefined;
    const attach = () => {
      const next = main.querySelector("h1");
      if (next === heading) return;
      seen?.disconnect();
      heading = next;
      setTitle(null);
      if (!next) return;
      seen = new IntersectionObserver(
        ([entry]) =>
          setTitle(
            !entry.isIntersecting && entry.boundingClientRect.top < 56 ? next.textContent : null
          ),
        { rootMargin: "-56px 0px 0px 0px" }
      );
      seen.observe(next);
    };
    attach();
    const mounted = new MutationObserver(attach);
    mounted.observe(main, { childList: true, subtree: true });
    return () => {
      mounted.disconnect();
      seen?.disconnect();
      setTitle(null);
    };
  }, [pathname]);
  return title;
}

const onScroll = (notify: () => void) => {
  window.addEventListener("scroll", notify, { passive: true });
  return () => window.removeEventListener("scroll", notify);
};

const never = () => () => {};
const shortcut = () => (/mac|iphone|ipad/i.test(navigator.platform) ? "⌘K" : "Ctrl K");

export function SiteTopBar({ tenant }: Readonly<{ tenant?: WorkspaceAvatarSource }>) {
  const t = useTranslations();
  const pathname = usePathname() ?? "/";
  const { user } = useAuthProfile();
  const signIn = useSignIn();
  const openPalette = useSitePaletteOpen((state) => state.setOpen);
  const hint = useSyncExternalStore(never, shortcut, () => "Ctrl K");
  const title = useScrolledTitle(pathname);
  const { isMobile } = useSidebar();
  // Clear at the top of the page, over the picture an object's page puts there; a bar of its own once content passes under.
  const scrolled = useSyncExternalStore(
    onScroll,
    () => window.scrollY > 8,
    () => false
  );

  const sectionHref = currentNavHref(pathname);
  const section = NAV_ITEMS.find((item) => item.href === sectionHref);
  const nested = section !== undefined && pathname !== section.href;
  const sectionTitle = section
    ? t(`nav.items.${section.key}.title` as Parameters<typeof t>[0])
    : null;

  return (
    <header
      data-over-art={scrolled ? undefined : ""}
      className={cn(
        "sticky top-0 z-[48] flex h-[var(--aqt-header-h)] shrink-0 items-center gap-2.5 px-3 transition-colors duration-150 md:gap-3 md:px-4",
        // The page fades out under the bar. A line would start from nowhere, clear of the menu's sheet.
        scrolled &&
          "bg-[color:var(--aqt-bg)] after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-2 after:bg-[linear-gradient(var(--aqt-bg),transparent)]"
      )}
    >
      <SidebarTrigger className="hidden md:inline-flex" />

      {/* Phone: an inner page goes back to its section; a section page names the product and the scope. */}
      {nested ? (
        <Button asChild variant="ghost" size="icon" className="-ml-1 shrink-0 md:hidden">
          <Link href={section.href} aria-label={t("nav.app.back", { section: sectionTitle ?? "" })}>
            <ChevronLeft aria-hidden />
          </Link>
        </Button>
      ) : (
        <div className={cn("flex min-w-0 items-center gap-2 md:hidden", title && "hidden")}>
          <Link href="/" prefetch={false} aria-label={t("common.homeLink")} className="shrink-0">
            {tenant ? (
              <WorkspaceAvatar workspace={tenant} size={30} />
            ) : (
              <Image
                src="/brand-mark.svg"
                alt=""
                width={30}
                height={30}
                className="size-[30px] rounded-[7px]"
              />
            )}
          </Link>
          {/* One pill at a time: they share one open state, and two open popovers dismiss each other. */}
          {isMobile ? <ScopePill /> : null}
        </div>
      )}

      <div className="flex min-w-0 flex-1 items-center gap-2 text-body">
        {nested ? (
          <HoverPrefetchLink
            href={section.href}
            className={cn(
              "shrink-0 text-[color:var(--aqt-fg-muted)] hover:text-[color:var(--aqt-fg)]",
              title && "max-md:hidden"
            )}
          >
            {sectionTitle}
          </HoverPrefetchLink>
        ) : null}
        {title ? (
          <>
            {nested ? (
              <span aria-hidden className="text-[color:var(--aqt-fg-faint)] max-md:hidden">
                /
              </span>
            ) : null}
            <span className="min-w-0 truncate font-semibold text-[color:var(--aqt-fg)] animate-in fade-in duration-150">
              {title}
            </span>
          </>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {/* From `md` the sidebar carries what is running, by its artwork. */}
        <span className="contents md:hidden">
          <ActiveEvents />
        </span>
        <Button
          type="button"
          variant="outline"
          data-well=""
          aria-keyshortcuts="Control+K Meta+K"
          onClick={() => openPalette(true)}
          className="hidden w-[clamp(18rem,27vw,380px)] justify-start gap-2 px-3 font-normal text-[color:var(--aqt-fg-dim)] md:inline-flex"
        >
          <Search aria-hidden />
          <span className="min-w-0 flex-1 truncate text-left">
            {t(tenant ? "nav.search.placeholderTenant" : "nav.app.searchPlaceholder")}
          </span>
          <kbd className="rounded border border-[color:var(--aqt-border-2)] px-1.5 py-0.5 font-sans text-label font-medium leading-none">
            {hint}
          </kbd>
        </Button>
        {user ? (
          <NotificationBell />
        ) : (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("nav.login")}
            onClick={signIn}
            className="md:hidden"
          >
            <LogIn aria-hidden />
          </Button>
        )}
      </div>
    </header>
  );
}
