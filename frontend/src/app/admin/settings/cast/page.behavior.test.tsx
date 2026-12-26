// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { control, mount, press, signIn, unmount } from "@/components/admin/cast/__fixtures__/dom";
import { ApiError } from "@/lib/api/error";
import type { CastAsset, CastStyleSummary } from "@/types/cast.types";

const service = vi.hoisted(() => ({
  listStyles: vi.fn(),
  listAssets: vi.fn(),
  getStyle: vi.fn(async () => new Promise(() => {})),
  deleteStyle: vi.fn(async () => {}),
  deleteAsset: vi.fn()
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), apiError: vi.fn(), success: vi.fn() }));

vi.mock("@/services/cast.service", () => ({ default: service }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: toast }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/settings/cast",
  useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/stores/workspace.store", () => ({
  useWorkspaceStore: (selector: (state: object) => unknown) => selector({ currentWorkspaceId: 3 })
}));
vi.mock("@/hooks/useCurrentWorkspace", () => ({
  useCurrentWorkspaceId: () => 3,
  useWorkspaceRead: () => ({ slug: "gnc" })
}));
vi.mock("@/hooks/cast/useCastData", () => ({ useSampleCastData: () => ({ data: null }) }));
vi.mock("@/components/cast/CastSceneView", () => ({ CastSceneView: () => null }));

import { WorkspaceSettingsShell } from "@/components/admin/workspace-settings/WorkspaceSettingsShell";
import CastStylesPage from "./page";

/** The page's actions stand in the settings shell's header. */
const WithHeader = () => (
  <WorkspaceSettingsShell basePath="/admin/settings">
    <CastStylesPage />
  </WorkspaceSettingsShell>
);

const winter: CastStyleSummary = {
  id: 1,
  name: "Winter",
  revision: 4,
  updated_at: "2026-12-24T12:00:00Z",
  tournaments: [
    { id: 14, name: "Cup 14" },
    { id: 13, name: "Cup 13" }
  ],
  on_air: false
};
const frame = {
  id: 7,
  kind: "font",
  name: "Moon.woff2",
  url: "https://files.test/moon.woff2",
  size_bytes: 1000
} as CastAsset;

beforeEach(() => {
  vi.clearAllMocks();
  service.listStyles.mockResolvedValue([winter]);
  service.listAssets.mockResolvedValue([frame]);
});
afterEach(unmount);

describe("the styles page", () => {
  it("is closed without cast.style, and reads nothing", async () => {
    signIn("cast.control", "tournament.update");
    await mount(<CastStylesPage />);
    expect(document.body.textContent).not.toContain("New style");
    expect(service.listStyles).not.toHaveBeenCalled();
    expect(service.listAssets).not.toHaveBeenCalled();
  });

  it("deletes a style only after naming the tournaments it takes the look from", async () => {
    signIn("cast.style");
    await mount(<CastStylesPage />);
    await press("Actions for style “Winter”");
    await press("Delete");
    expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("Cup 14, Cup 13");
    expect(service.deleteStyle).not.toHaveBeenCalled();

    await press("Delete");
    expect(service.deleteStyle).toHaveBeenCalledExactlyOnceWith(3, 1);
  });

  it("offers the caster's panel only to who may use it", async () => {
    signIn("cast.style");
    await mount(<WithHeader />);
    expect(document.body.textContent).not.toContain("Caster panel");
    await unmount();
    signIn("cast.style", "cast.control");
    await mount(<WithHeader />);
    expect(control("Caster panel").getAttribute("href")).toBe("/cast/gnc");
  });

  it("names the styles that still use a file it could not delete", async () => {
    signIn("cast.style");
    service.deleteAsset.mockRejectedValue(
      new ApiError(409, [
        { code: "cast_asset_in_use", msg: "The style uses the file", field: "Winter" },
        { code: "cast_asset_in_use", msg: "The style uses the file", field: "Cup: final" }
      ])
    );
    await mount(<CastStylesPage />);
    await press("Delete file Moon.woff2");
    await press("Delete");
    expect(toast.apiError.mock.lastCall![1].description).toContain("Winter, Cup: final");
    expect(control("Delete file Moon.woff2")).toBeTruthy();
  });

  it("tells a community without styles what goes on air", async () => {
    signIn("cast.style");
    service.listStyles.mockResolvedValue([]);
    await mount(<CastStylesPage />);
    expect(document.body.textContent).toContain("the platform’s scenes");
    expect(control("New style")).toBeTruthy();
  });
});
