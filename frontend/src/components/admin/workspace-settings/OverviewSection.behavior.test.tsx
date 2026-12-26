// @vitest-environment happy-dom
//
// The root of both settings shells. What is pinned here:
//  1. the checklist reads the record: an icon and a bound Discord guild are
//     done, everything this workspace has not set up is not;
//  2. every "Set up" link stays inside the shell the reader is in:
//     `/admin/settings/<section>` for the current workspace,
//     `/admin/workspaces/8/<section>` for a superuser looking at another one;
//  3. the overview is read-only: it never mounts a save bar;
//  4. "First tournament" is claimed missing only once the count is known.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, forwardRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SettingsRootPage from "@/app/admin/settings/page";
import WorkspaceRootPage from "@/app/admin/workspaces/[id]/page";
import { TooltipProvider } from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import type { Workspace } from "@/types/workspace.types";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getById = vi.fn();
vi.mock("@/services/workspace.service", () => ({
  default: { getById: (...args: unknown[]) => getById(...args), update: vi.fn() }
}));

const listTournaments = vi.fn();
vi.mock("@/services/tournament.service", () => ({
  default: { listTournaments: (...args: unknown[]) => listTournaments(...args) }
}));

const setCurrentWorkspace = vi.fn();
const canAccessPermission = vi.fn();

let pathname = "/admin/settings";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useParams: () => ({ id: "8" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() })
}));

vi.mock("next/link", () => ({
  default: forwardRef<
    HTMLAnchorElement,
    { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>
  >(function Link({ href, children, ...props }, ref) {
    return (
      <a ref={ref} href={href} {...props}>
        {children}
      </a>
    );
  })
}));

vi.mock("next/image", () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => (
    // eslint-disable-next-line @next/next/no-img-element -- this IS the next/image stand-in
    <img {...props} alt={props.alt ?? ""} />
  )
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    isLoaded: true,
    isSuperuser: true,
    isWorkspaceAdmin: () => true,
    canAccessPermission: (...args: unknown[]) => canAccessPermission(...args)
  })
}));

vi.mock("@/stores/workspace.store", () => ({
  useWorkspaceStore: (
    selector: (state: {
      currentWorkspaceId: number;
      fetchWorkspaces: () => void;
      setCurrentWorkspace: (id: number) => void;
    }) => unknown
  ) =>
    selector({
      currentWorkspaceId: 8,
      fetchWorkspaces: vi.fn(),
      setCurrentWorkspace: (id) => setCurrentWorkspace(id)
    })
}));

vi.mock("@craazzzyyfoxx/admin-kit/kit/SaveBar", () => ({
  SaveBar: () => <div data-save-bar />
}));

const WORKSPACE: Workspace = {
  id: 8,
  slug: "rivals",
  name: "Rivals Cup",
  description: null,
  disciplines_enabled: ["overwatch"],
  tagline: null,
  about: null,
  discord_url: null,
  twitch_url: null,
  boosty_url: null,
  icon_url: "/icon.png",
  is_active: true,
  is_hidden: false,
  timezone: "UTC",
  branding_enabled: false,
  brand_primary: null,
  brand_secondary: null,
  brand_background: null,
  brand_surface: null,
  brand_accent: null,
  brand_foreground: null,
  brand_muted: null,
  brand_border: null,
  brand_ring: null,
  brand_destructive: null,
  subdomain: null,
  seo_title: null,
  seo_description: null,
  custom_domain: null,
  custom_domain_verified_at: null,
  custom_domain_verification_token: null,
  discord_guild_id: "123456789",
  discord_guild_verified_at: "2026-10-01T00:00:00Z",
  verification_status: "unverified",
  default_division_grid_versions: {},
  effective_division_grid_versions: {},
  newcomer_scope: "workspace"
};

let container: HTMLDivElement;
let root: Root;

async function render(Page: () => React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
      >
        <TooltipProvider>
          <Page />
        </TooltipProvider>
      </QueryClientProvider>
    );
  });
  for (let turn = 0; turn < 4; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

/** Checklist rows by title: done or not, and where "Set up" points. */
function rows() {
  return Object.fromEntries(
    [...container.querySelectorAll('[aria-label="Setup checklist"] > li')].map((row) => [
      row.querySelector("p")?.textContent,
      {
        state: row.querySelector(".sr-only")?.textContent ?? null,
        href: row.querySelector("a")?.getAttribute("href") ?? null
      }
    ])
  );
}

beforeEach(() => {
  pathname = "/admin/settings";
  getById.mockReset().mockResolvedValue(WORKSPACE);
  listTournaments.mockReset().mockResolvedValue({ results: [], total: 0 });
  setCurrentWorkspace.mockReset();
  canAccessPermission.mockReset().mockReturnValue(true);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("Workspace settings overview", () => {
  it("marks what the record has as done and the rest as not yet", async () => {
    await render(SettingsRootPage);

    expect(getById).toHaveBeenCalledWith(8);
    expect(container.textContent).toContain("Rivals Cup");
    expect(container.textContent).toContain("/workspace/rivals");
    const done = Object.entries(rows())
      .filter(([, row]) => row.state === "Done")
      .map(([title]) => title);
    expect(done).toEqual(["Icon", "Discord server"]);
    expect(Object.keys(rows())).toHaveLength(9);
    expect(Object.keys(rows())[0]).toBe("First tournament");
  });

  it("sends a community without tournaments to create one there, wherever the admin is now", async () => {
    pathname = "/admin/workspaces/8";
    await render(WorkspaceRootPage);

    expect(rows()["First tournament"]).toEqual({
      state: "Not yet",
      href: "/admin/tournaments?create=1"
    });
    await act(async () => {
      container.querySelector<HTMLAnchorElement>('a[href="/admin/tournaments?create=1"]')?.click();
    });
    expect(setCurrentWorkspace).toHaveBeenCalledWith(8);
  });

  it("marks the first tournament done, and claims nothing while the count is unknown", async () => {
    listTournaments.mockResolvedValue({ results: [], total: 3 });
    await render(SettingsRootPage);
    expect(rows()["First tournament"]).toEqual({ state: "Done", href: null });

    await act(async () => root.unmount());
    container.remove();
    listTournaments.mockRejectedValue(new Error("offline"));
    await render(SettingsRootPage);
    expect(rows()["First tournament"]).toEqual({ state: null, href: null });
  });

  it("claims nothing missing to staff who may not create tournaments: hidden ones are not in their count", async () => {
    canAccessPermission.mockImplementation((permission: string) => permission !== "tournament.create");
    await render(SettingsRootPage);

    expect(rows()["First tournament"]).toEqual({ state: null, href: null });
  });

  it.each([
    ["/admin/settings", SettingsRootPage],
    ["/admin/workspaces/8", WorkspaceRootPage]
  ] as const)("links each missing item into its section under %s", async (basePath, Page) => {
    pathname = basePath;
    await render(Page);

    const byTitle = rows();
    expect(byTitle["Description and tagline"].href).toBe(`${basePath}/general#community`);
    expect(byTitle["Site branding"].href).toBe(`${basePath}/branding#palette`);
    expect(byTitle["Subdomain"].href).toBe(`${basePath}/domain#address`);
    // Done items and the superuser-set verification offer nothing to click.
    expect(byTitle["Icon"].href).toBeNull();
    expect(byTitle["Discord server"].href).toBeNull();
    expect(byTitle["Platform verification"].href).toBeNull();
  });

  // The ghost of General under it is a form, but an inert preview of one.
  it("is read-only: no save bar, no form controls", async () => {
    await render(SettingsRootPage);

    const outsidePreview = (selector: string) =>
      [...container.querySelectorAll(selector)].filter((node) => !node.closest("[inert]"));
    expect(outsidePreview("[data-save-bar]")).toEqual([]);
    expect(outsidePreview("input, textarea, select, [role='switch']")).toEqual([]);
  });
});
