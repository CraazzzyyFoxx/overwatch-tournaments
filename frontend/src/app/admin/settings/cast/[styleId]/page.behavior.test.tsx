// @vitest-environment happy-dom
//
// The page around the editor: what happens to unsaved scenes when the stored
// style changes, disappears or cannot be read.
import { act, Suspense, lazy, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mount, press, settle, signIn, unmount } from "@/components/admin/cast/__fixtures__/dom";
import { dropDraft } from "@/components/admin/cast/drafts";
import { ApiError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import type { CastStyle, StoredCastStyleDocument } from "@/types/cast.types";

const service = vi.hoisted(() => ({
  getStyle: vi.fn(),
  updateStyle: vi.fn(),
  createStyle: vi.fn(),
  listAssets: vi.fn(async () => [])
}));
vi.mock("@/services/cast.service", () => ({ default: service }));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/fetch", () => ({ apiFetch }));
vi.mock("next/dynamic", () => ({
  default: (load: () => Promise<ComponentType<object>>) => {
    const Loaded = lazy(async () => ({ default: await load() }));
    return function Dynamic(props: object) {
      return (
        <Suspense>
          <Loaded {...props} />
        </Suspense>
      );
    };
  }
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ styleId: "1" }),
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/settings/cast/1",
  useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/stores/workspace.store", () => ({
  useWorkspaceStore: (selector: (state: object) => unknown) => selector({ currentWorkspaceId: 3 })
}));
vi.mock("@/hooks/useCurrentWorkspace", () => ({
  useCurrentWorkspaceId: () => 3,
  useWorkspaceRead: () => undefined
}));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => true }));
vi.mock("@/hooks/cast/useCastState", () => ({
  useCastState: () => ({ data: { style_id: null } })
}));
vi.mock("@/components/cast/CastSceneView", () => ({ CastSceneView: () => null }));
vi.mock("@/components/admin/cast/usePreview", () => ({
  SAMPLE: "sample",
  usePreview: () => ({
    options: [],
    onAirId: null,
    value: "sample",
    pick: vi.fn(),
    failed: false,
    retry: vi.fn(),
    data: { workspace: { color: null }, match: null }
  })
}));

// Loaded ahead: the page's own lazy import then resolves within a tick.
import "@/components/admin/cast/StyleEditor";
import CastStylePage from "./page";

const stored = (revision: number): CastStyle => ({
  id: 1,
  workspace_id: 3,
  name: "Winter",
  revision,
  document: { ...TEMPLATE_DOCUMENT },
  assets: []
});
const gone = new ApiError(404, [{ msg: "Style not found", code: "not_found" }]);
const before = TEMPLATE_DOCUMENT.scenes.match.layers.length;
const page = () => document.body.textContent!;
const open = async (session?: Awaited<ReturnType<typeof mount>>) => {
  const client = await mount(<CastStylePage />, session);
  await settle();
  return client;
};

beforeEach(() => {
  vi.clearAllMocks();
  dropDraft(3, 1);
  signIn("cast.style");
  service.getStyle.mockResolvedValue(stored(4));
});
afterEach(unmount);

describe("a style deleted in another tab", () => {
  it("does not take the open editor away on a background read", async () => {
    const client = await open();
    await press("Text");
    service.getStyle.mockRejectedValue(gone);
    await act(async () => client.refetchQueries({ queryKey: castQueryKeys.style(3, 1) }));
    await settle();
    expect(page()).toContain("Unsaved changes");

    service.updateStyle.mockRejectedValue(gone);
    service.createStyle.mockResolvedValue({ ...stored(1), id: 9 });
    await press("Save");
    await press("Save as new");
    expect(service.createStyle.mock.lastCall![1].document.scenes.match.layers).toHaveLength(
      before + 1
    );
  });

  it("still opens with the edits left here, and is missing without them", async () => {
    await open();
    await press("Text");
    await unmount();
    service.getStyle.mockRejectedValue(gone);
    await open();
    expect(page()).toContain("This style was deleted");
    expect(page()).toContain("Unsaved changes");

    await unmount();
    dropDraft(3, 1);
    await open();
    expect(page()).toContain("No such style");
  });
});

describe("a style saved before the scenes “Results” and “Draft” existed", () => {
  const { match, rosters, bans, bracket, pause } = TEMPLATE_DOCUMENT.scenes;
  const old: StoredCastStyleDocument = {
    version: 1,
    colors: TEMPLATE_DOCUMENT.colors,
    // The server answers `null` for a scene it does not have.
    scenes: { match, rosters, bans, bracket, pause, result: null, draft: null }
  };

  beforeEach(async () => {
    const actual =
      await vi.importActual<typeof import("@/services/cast.service")>("@/services/cast.service");
    apiFetch.mockImplementation(async () => Response.json({ ...stored(4), document: old }));
    service.getStyle.mockImplementation(actual.default.getStyle);
  });

  it("opens with all of them and nothing to save, also after edits left here are undone", async () => {
    const session = await open();
    await press("Results");
    expect(page()).toContain("Players table");
    expect(page()).not.toContain("Unsaved changes");

    await press("Text");
    await unmount();
    await open(session);
    expect(page()).toContain("Unsaved changes");
    await press("Draft");
    expect(page()).toContain("Latest picks");
    await press("Undo");
    expect(page()).not.toContain("Unsaved changes");
  });
});

describe("a style left while it was being saved", () => {
  const leaveSaving = async () => {
    let settleSave!: { resolve: (style: CastStyle) => void; reject: (error: unknown) => void };
    service.updateStyle.mockReturnValueOnce(
      new Promise((resolve, reject) => (settleSave = { resolve, reject }))
    );
    const session = await open();
    await press("Text");
    await press("Save");
    await unmount();
    await open(session);
    // Neither the old revision nor the edits as unsaved: the answer decides.
    expect(page()).not.toContain("Winter");
    return settleSave;
  };

  it("opens on what the save stored, with nothing unsaved and no false conflict", async () => {
    const save = await leaveSaving();
    save.resolve(stored(5));
    await settle();
    expect(page()).toContain("Winter");
    expect(page()).not.toContain("Unsaved changes");
    expect(document.querySelector("[role=dialog]")).toBeNull();

    service.updateStyle.mockResolvedValue(stored(6));
    await press("Text");
    await press("Save");
    expect(service.updateStyle.mock.lastCall![2].revision).toBe(5);
  });

  it("opens with the edits when the save failed", async () => {
    const save = await leaveSaving();
    save.reject(new ApiError(503, [{ msg: "down", code: "unavailable" }]));
    await settle();
    expect(page()).toContain("Unsaved changes");
  });
});

describe("a style saved in another tab", () => {
  beforeEach(async () => {
    await open();
    await press("Text");
    await unmount();
    service.getStyle.mockResolvedValue(stored(5));
    await open();
  });

  it("replaces the edits with the new version only when asked", async () => {
    expect(page()).toContain("The style was changed in another tab");
    expect(page()).toContain("Unsaved changes");
    await press("Load the new version");
    expect(page()).not.toContain("Unsaved changes");

    service.updateStyle.mockResolvedValue(stored(6));
    await press("Text");
    await press("Save");
    expect(service.updateStyle.mock.lastCall![2].revision).toBe(5);
  });

  it("keeps the edits when the new version could not be read", async () => {
    service.getStyle.mockRejectedValue(new ApiError(503, [{ msg: "down", code: "unavailable" }]));
    await press("Load the new version");
    expect(page()).toContain("Unsaved changes");
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
  });
});
