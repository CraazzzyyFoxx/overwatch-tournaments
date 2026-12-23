"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { SiteBottomNav } from "@/components/site/SiteBottomNav";
import { SiteCommandPalette } from "@/components/site/SiteCommandPalette";
import { SiteFooter, type TenantSource } from "@/components/site/SiteFooter";
import { SiteSidebar } from "@/components/site/SiteSidebar";
import { SiteTopBar } from "@/components/site/SiteTopBar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { SIDEBAR_COOKIE_NAMES, SITE_SHELL_WIDE_COOKIE } from "@/lib/site/sidebar-cookies";
import { cn } from "@/lib/utils";

const SHELL_STYLE = {
  "--sidebar-width": "var(--aqt-sidebar-w)",
  "--sidebar-width-icon": "var(--aqt-sidebar-rail-w)"
} as CSSProperties;

/**
 * A live room: the sidebar steps back to its rail, and the page takes the whole window, with no footer and no bottom
 * bar, so a captain on the clock has every pixel of it.
 */
const ROOMS = /^\/(draft|scrims|tournaments\/[^/]+\/pregame)\/./;

/** Boards and tables that use every pixel; everything else keeps the 1440px measure. */
const WIDE_PAGES = /^\/tournaments\/[^/]+\/(bracket|table|ranking|stats)(\/|$)/;

interface SiteShellProps {
  tenantMode?: boolean;
  /** The host community on a tenant host, resolved server-side. */
  tenantWorkspace?: TenantSource;
  /** The saved choice from 2xl up; `undefined` when never made. */
  sidebarPinned?: boolean;
  /** Whether this browser was last seen at 2xl or wider: the server cannot measure it. */
  wideHint?: boolean;
  children: ReactNode;
}

/**
 * The site as an app: a sidebar (from `md`), a top bar, the page, and a bottom bar on a phone.
 *
 * From 2xl the sidebar stands open beside the page. Below it the page keeps the width its own `lg:`/`xl:` layouts
 * expect: the sidebar is an icon rail, and opening it lays it over the page instead of squeezing it.
 */
export function SiteShell({
  tenantMode = false,
  tenantWorkspace,
  sidebarPinned,
  wideHint = false,
  children
}: Readonly<SiteShellProps>) {
  const t = useTranslations();
  const pathname = usePathname() ?? "/";
  const room = ROOMS.test(pathname);
  const screen = useMediaQuery("(min-width: 1520px)", wideHint);
  const wide = screen && !room;
  const [pinned, setPinned] = useState(sidebarPinned ?? true);
  const [overlay, setOverlay] = useState(false);
  const tenant = tenantMode ? tenantWorkspace : undefined;
  const measure = cn(
    "mx-auto w-full px-4 md:px-6 xl:px-10",
    room ? "xl:px-6" : !WIDE_PAGES.test(pathname) && "max-w-site"
  );

  // shortcut: a first visit from a wide screen paints the rail, then opens; the cookie fixes every later load.
  useEffect(() => {
    document.cookie = `${SITE_SHELL_WIDE_COOKIE}=${screen ? 1 : 0}; path=/; max-age=31536000`;
  }, [screen]);

  const [overlayPath, setOverlayPath] = useState(pathname);
  if (overlayPath !== pathname) {
    setOverlayPath(pathname);
    setOverlay(false);
  }

  return (
    <SidebarProvider
      cookieName={wide ? SIDEBAR_COOKIE_NAMES.site : SIDEBAR_COOKIE_NAMES.siteOverlay}
      open={wide ? pinned : overlay}
      onOpenChange={wide ? setPinned : setOverlay}
      style={SHELL_STYLE}
      data-site-shell={tenant ? "tenant" : ""}
      data-sidebar-pinned={wide && pinned ? "" : undefined}
      data-room={room ? "" : undefined}
    >
      <a
        href="#main-content"
        className="absolute left-3 top-3 z-[80] rounded-lg bg-[color:var(--aqt-card-2)] px-3 py-2 text-sm font-medium text-[color:var(--aqt-fg)] ring-2 ring-ring not-focus:sr-only"
      >
        {t("common.skipToContent")}
      </a>
      <SiteSidebar tenant={tenant} />
      {!wide && overlay ? (
        <div
          aria-hidden
          onClick={() => setOverlay(false)}
          className="fixed inset-0 z-[49] hidden bg-background/70 animate-in fade-in duration-150 md:block"
        />
      ) : null}
      <SidebarInset className="isolate bg-transparent">
        <SiteTopBar tenant={tenant} />
        <main
          id="main-content"
          tabIndex={-1}
          className={cn(
            measure,
            "flex flex-1 flex-col gap-4 pt-5 outline-hidden md:gap-6",
            // No footer here to keep the room's own bar off its last row.
            room ? "pb-[var(--overlay-bar-h,0px)] pt-2" : "md:pt-6"
          )}
        >
          {children}
        </main>
        {room ? null : <SiteFooter tenant={tenant} measure={measure} />}
      </SidebarInset>
      {room ? null : <SiteBottomNav tenant={tenant} />}
      <SiteCommandPalette />
    </SidebarProvider>
  );
}
