import React from "react";
import { cookies, headers } from "next/headers";
import { SiteShell } from "@/components/site/SiteShell";
import { FloatStack } from "@/components/notifications/FloatStack";
import disciplineService from "@/services/discipline.service";
import notificationService from "@/services/notification.service";
import workspaceService from "@/services/workspace.service";
import { getAccessToken, getRefreshToken } from "@/lib/auth/cookies";
import { RELEASE_SEEN_COOKIE, RELEASES, releaseForCard } from "@/lib/changelog/releases";
import {
  DISMISSED_ANNOUNCEMENTS_COOKIE,
  withoutDismissedAnnouncements
} from "@/lib/notifications/announcement-dismissed";
import { COOKIE_CONSENT_COOKIE } from "@/lib/site/cookie-consent";
import { SIDEBAR_COOKIE_NAMES, SITE_SHELL_WIDE_COOKIE, parseSidebarOpenCookie } from "@/lib/site/sidebar-cookies";
import { deriveWorkspacePalette } from "@/lib/workspace/theme";
import { InstalledGames } from "@/components/workspace/InstalledGames";
import { WorkspaceThemeSync } from "@/components/workspace/WorkspaceThemeSync";
import { WorkspaceHostLock } from "@/components/workspace/WorkspaceHostLock";
import ZoneIntlProvider from "@/i18n/ZoneIntlProvider";
import type { NotificationItem } from "@/types/notification.types";
import type { Workspace } from "@/types/workspace.types";

// Resolve the current workspace server-side. On a tenant (white-label) host
// `proxy.ts` (Task 6) injects `x-owt-workspace-id` — authoritative, host
// beats cookie — so the palette seed and the tenant header logo both follow the
// host, not a stale cookie. On the apex we fall back to the workspace cookie
// (legacy `aqt-` as a second fallback). Failures degrade to null.
async function resolveCurrentWorkspace(): Promise<Workspace | null> {
  try {
    const h = await headers();
    const cookieStore = await cookies();
    const raw =
      h.get("x-owt-workspace-id") ??
      cookieStore.get("owt-workspace-id")?.value ??
      cookieStore.get("aqt-workspace-id")?.value;
    const id = raw ? Number(raw) : NaN;
    if (!Number.isFinite(id)) return null;
    return await workspaceService.getById(id);
  } catch {
    return null;
  }
}

// Active announcements, server-side, so the banner is in the first paint rather
// than popping in after hydration. The read is `AuthOptional`, so it works for
// an anonymous visitor too.
//
// `undefined` on failure, never `[]`: an empty array is a legitimate answer
// ("nothing to announce") that the banner would trust for a full staleTime,
// which would swallow a real announcement whenever SSR could not reach the
// gateway. Undefined lets the client fetch it instead.
async function resolveActiveAnnouncements(): Promise<NotificationItem[] | undefined> {
  try {
    return await notificationService.activeAnnouncements();
  } catch {
    return undefined;
  }
}

export default async function SiteLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const requestHeaders = await headers();
  const tenantMode = requestHeaders.get("x-owt-host-mode") === "tenant";
  // Custom workspace branding is tenant-only: a subdomain / custom-domain host
  // paints its workspace's palette. The shared platform (apex) host applies no
  // customization at all, so it needs neither the workspace nor a palette seed.
  const [workspace, announcements, games, cookieStore] = await Promise.all([
    tenantMode ? resolveCurrentWorkspace() : null,
    resolveActiveAnnouncements(),
    // Every block's game names and marks (spec §6.1), seeded once here for the header and every streamed page.
    disciplineService.list("all").catch(() => null),
    cookies()
  ]);

  // A browser with no trace of an earlier visit: to its reader nothing here is a new version. The refresh cookie
  // counts as signed in, it outlives the access one.
  const seenRelease = cookieStore.get(RELEASE_SEEN_COOKIE)?.value;
  const isNewcomer =
    !seenRelease &&
    !cookieStore.get(COOKIE_CONSENT_COOKIE)?.value &&
    !getAccessToken(cookieStore) &&
    !getRefreshToken(cookieStore);

  const seed = workspace ? deriveWorkspacePalette(workspace) : null;
  const style: React.CSSProperties | undefined = seed
    ? ({ ...seed, backgroundColor: "var(--aqt-bg)" } as React.CSSProperties)
    : undefined;

  return (
    <ZoneIntlProvider zone="web">
      <InstalledGames games={games}>
        <div className="site-theme min-h-screen w-full" style={style}>
          <WorkspaceHostLock workspaceId={tenantMode && workspace ? workspace.id : null} />
          <WorkspaceThemeSync />
          <SiteShell
            tenantMode={tenantMode}
            tenantWorkspace={
              tenantMode && workspace
                ? {
                    id: workspace.id,
                    name: workspace.name,
                    icon_url: workspace.icon_url,
                    discord_url: workspace.discord_url,
                    twitch_url: workspace.twitch_url,
                    boosty_url: workspace.boosty_url
                  }
                : undefined
            }
            sidebarPinned={parseSidebarOpenCookie(cookieStore.get(SIDEBAR_COOKIE_NAMES.site)?.value)}
            wideHint={cookieStore.get(SITE_SHELL_WIDE_COOKIE)?.value === "1"}
            notices={
              <FloatStack
                initialAnnouncements={withoutDismissedAnnouncements(
                  announcements,
                  cookieStore.get(DISMISSED_ANNOUNCEMENTS_COOKIE)?.value
                )}
                tenantWorkspaceId={tenantMode && workspace ? workspace.id : null}
                // A community's own host speaks for the community, not for the platform's releases.
                release={tenantMode || isNewcomer ? null : releaseForCard(seenRelease)}
                newcomerRelease={!tenantMode && isNewcomer ? RELEASES[0].version : null}
              />
            }
          >
            {children}
          </SiteShell>
        </div>
      </InstalledGames>
    </ZoneIntlProvider>
  );
}
