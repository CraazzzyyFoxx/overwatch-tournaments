// @vitest-environment happy-dom
//
// The pickup mix tool used to replace the site shell entirely: its own top
// bar, its own palette, a fixed full-viewport frame. Hosting a mix is a
// member-level grant, read by the same audience as the rest of the site, so
// its shell must be the site's own.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { describe, it, expect, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { BalancerTournamentSummary } from "@/types/balancer-admin.types";

let pathname = "/balancer/mix";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    isLoaded: true,
    canAccessAdminRoute: () => true,
    canAccessPermission: () => true,
  }),
}));

vi.mock("@/stores/workspace.store", () => ({
  useWorkspaceStore: (selector: (s: { currentWorkspaceId: number | null }) => unknown) =>
    selector({ currentWorkspaceId: 1 }),
}));

let summary: BalancerTournamentSummary | null = null;
let contextStatus = "ready";
vi.mock("@/app/balancer/useToolContext", () => ({
  useToolContext: () => ({ status: contextStatus, summary }),
}));

vi.mock("@/components/site/SiteShell", () => ({
  SiteShell: ({ children }: { children: ReactNode }) => <div data-testid="site-shell">{children}</div>,
}));

import { BalancerLayoutClient } from "./BalancerLayoutClient";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe("BalancerLayoutClient on /balancer/mix", () => {
  it("stands in the site's own shell, not the admin's", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="en" messages={en}>
          <BalancerLayoutClient>
            <div data-testid="tool-content">mix tool</div>
          </BalancerLayoutClient>
        </NextIntlClientProvider>,
      );
    });

    expect(
      container.querySelector('[data-testid="site-shell"] [data-testid="tool-content"]')
    ).not.toBeNull();

    act(() => root.unmount());
    container.remove();
  });
});

describe("BalancerLayoutClient on /balancer?tournament=", () => {
  it("puts the board in a main landmark named by an h1, and words the tournament's status", async () => {
    pathname = "/balancer";
    summary = { id: 5, name: "Spring Cup", status: "announcement", workspace_id: 1 };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="en" messages={en}>
          <BalancerLayoutClient>
            <div data-testid="tool-content">board</div>
          </BalancerLayoutClient>
        </NextIntlClientProvider>,
      );
    });

    const main = container.querySelector("main");
    expect(main?.querySelector('[data-testid="tool-content"]')).not.toBeNull();
    expect(main?.querySelector("h1")?.textContent).toBe("Balancer: Spring Cup");
    const banner = container.querySelector("header");
    expect(banner?.textContent).toContain(en.common.statusBadge.announcement);
    expect(banner?.textContent).not.toContain("announcement");

    act(() => root.unmount());
    container.remove();
    pathname = "/balancer/mix";
    summary = null;
  });
});

describe("BalancerLayoutClient without a tournament", () => {
  it("words the empty state in the reader's language", async () => {
    pathname = "/balancer";
    contextStatus = "missing";
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ru" messages={ru}>
          <BalancerLayoutClient>
            <div data-testid="tool-content">board</div>
          </BalancerLayoutClient>
        </NextIntlClientProvider>,
      );
    });

    expect(container.querySelector("h1")?.textContent).toBe(ru.balancerTool.page.layout.noTournamentTitle);
    expect(container.textContent).toContain(ru.balancerTool.page.layout.openTournament);
    expect(container.textContent).not.toContain("No tournament selected");
    expect(container.textContent).not.toContain("Open a tournament");

    act(() => root.unmount());
    container.remove();
    pathname = "/balancer/mix";
    contextStatus = "ready";
  });
});
