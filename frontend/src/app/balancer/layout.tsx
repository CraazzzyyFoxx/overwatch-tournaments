import type { ReactNode } from "react";
import { cookies, headers } from "next/headers";

import { BalancerLayoutClient } from "@/app/balancer/BalancerLayoutClient";
import ZoneIntlProvider from "@/i18n/ZoneIntlProvider";
import { WorkspaceHostLock } from "@/components/workspace/WorkspaceHostLock";
import { WorkspaceThemeSync } from "@/components/workspace/WorkspaceThemeSync";
import { SIDEBAR_COOKIE_NAMES, SITE_SHELL_WIDE_COOKIE, parseSidebarOpenCookie } from "@/lib/site/sidebar-cookies";
import workspaceService from "@/services/workspace.service";

type BalancerLayoutProps = {
  children: ReactNode;
};

export default async function BalancerLayout({ children }: Readonly<BalancerLayoutProps>) {
  const requestHeaders = await headers();
  const cookieStore = await cookies();
  const tenantId = requestHeaders.get("x-owt-workspace-id");
  const tenantWorkspace = requestHeaders.get("x-owt-host-mode") === "tenant" && tenantId
    ? await workspaceService.getById(Number(tenantId))
    : null;
  return (
    <ZoneIntlProvider zone="tools">
      <WorkspaceHostLock workspaceId={tenantWorkspace?.id ?? null} />
      <WorkspaceThemeSync />
      <BalancerLayoutClient
        tenantWorkspace={tenantWorkspace}
        sidebarPinned={parseSidebarOpenCookie(cookieStore.get(SIDEBAR_COOKIE_NAMES.site)?.value)}
        wideHint={cookieStore.get(SITE_SHELL_WIDE_COOKIE)?.value === "1"}
      >
        {children}
      </BalancerLayoutClient>
    </ZoneIntlProvider>
  );
}
