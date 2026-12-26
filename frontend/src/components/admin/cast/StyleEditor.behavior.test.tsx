// @vitest-environment happy-dom
//
// What an organizer can lose or break here: edits sent against the wrong
// revision, edits dropped by a conflict, a style on air changed by accident.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/error";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import type { CastAsset, CastLayer, CastStyle, CastStyleDocument } from "@/types/cast.types";
import { chooseFile, control, mount, press, settle, unmount } from "./__fixtures__/dom";

const service = vi.hoisted(() => ({
  updateStyle: vi.fn(),
  createStyle: vi.fn(),
  uploadAsset: vi.fn(),
  listAssets: vi.fn()
}));
const push = vi.hoisted(() => vi.fn());
const cast = vi.hoisted(() => ({
  state: undefined as { style_id: number | null; style_revision?: number } | undefined
}));
const screen = vi.hoisted(() => ({ wide: true }));
/** What the canvas was given last. */
const drawn = vi.hoisted(() => ({
  plate: null as { title: string } | null,
  phases: [] as string[]
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), apiError: vi.fn() }));

vi.mock("@/services/cast.service", () => ({ default: service }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, prefetch: vi.fn() }),
  usePathname: () => "/admin/settings/cast/1",
  useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => screen.wide }));
vi.mock("@/hooks/cast/useCastState", () => ({
  useCastState: () => ({ data: cast.state })
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: toast }));
vi.mock("./font-check", () => ({ fontHasCyrillic: async () => true }));
vi.mock("@/components/cast/CastSceneView", () => ({
  CastSceneView: (props: { plate: { title: string } | null }) => {
    drawn.plate = props.plate;
    return null;
  }
}));
vi.mock("./usePreview", () => ({
  SAMPLE: "sample",
  usePreview: (_workspaceId: number, _workspace: unknown, _longNames: boolean, phase: string) => {
    drawn.phases.push(phase);
    return {
      options: [],
      onAirId: null,
      value: "sample",
      pick: vi.fn(),
      failed: false,
      lacking: false,
      retry: vi.fn(),
      data: { workspace: { color: null }, match: null }
    };
  }
}));

import { dropDraft, readDraft } from "./drafts";
import { StyleEditor } from "./StyleEditor";

const style: CastStyle = {
  id: 1,
  workspace_id: 3,
  name: "Winter",
  revision: 4,
  document: TEMPLATE_DOCUMENT,
  assets: []
};
const stored = (revision: number) => ({ ...style, revision });
const layersSent = (document: CastStyleDocument) => document.scenes.match.layers.length;
const before = layersSent(TEMPLATE_DOCUMENT);
const onReload = vi.fn();
const open = (props: Partial<React.ComponentProps<typeof StyleEditor>> = {}) =>
  mount(
    <StyleEditor
      workspaceId={3}
      workspace={undefined}
      style={style}
      onReload={onReload}
      {...props}
    />
  );
/** A request that is answered when the test says so. */
function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}
const key = async (init: KeyboardEventInit) => {
  await act(
    async () =>
      void document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }))
  );
};
const dialog = () => document.querySelector("[role=dialog]");

beforeEach(async () => {
  vi.clearAllMocks();
  dropDraft(3, 1);
  cast.state = { style_id: null };
  screen.wide = true;
  service.listAssets.mockResolvedValue([]);
  onReload.mockResolvedValue(undefined);
  await open();
});
afterEach(unmount);

const isDirty = () => document.body.textContent!.includes("Unsaved changes");

describe("saving", () => {
  it("sends the revision the edit started from, then the one the server gave back", async () => {
    service.updateStyle.mockResolvedValueOnce(stored(5)).mockResolvedValueOnce(stored(6));

    await press("Text");
    expect(isDirty()).toBe(true);
    await press("Save");
    expect(service.updateStyle).toHaveBeenLastCalledWith(3, 1, {
      revision: 4,
      document: expect.anything()
    });
    expect(layersSent(service.updateStyle.mock.lastCall![2].document)).toBe(before + 1);
    expect(isDirty()).toBe(false);

    await press("Text");
    await press("Save");
    expect(service.updateStyle.mock.lastCall![2].revision).toBe(5);
  });

  it("asks first when the style is on air", async () => {
    cast.state = { style_id: 1 };
    service.updateStyle.mockResolvedValue(stored(5));

    await press("Text");
    await press("Save");
    expect(service.updateStyle).not.toHaveBeenCalled();
    await press("Save on air");
    expect(service.updateStyle).toHaveBeenCalledOnce();
  });

  it("asks as well while nobody knows what is on air", async () => {
    cast.state = undefined;
    await press("Text");
    await press("Save");
    expect(service.updateStyle).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("This style may be on air");
  });

  it("lets undo stop at what was saved, even inside one run of arrow keys", async () => {
    service.updateStyle.mockResolvedValue(stored(5));
    await press("Text");
    await key({ key: "ArrowRight" });
    await press("Save");
    await key({ key: "ArrowRight" });
    expect(isDirty()).toBe(true);
    await press("Undo");
    expect(isDirty()).toBe(false);
  });
});

describe("edits that were left without saving", () => {
  it("come back with the style, marked unsaved and with their history", async () => {
    await press("Text");
    await unmount();
    await open();
    expect(isDirty()).toBe(true);
    service.updateStyle.mockResolvedValue(stored(5));
    await press("Save");
    expect(service.updateStyle.mock.lastCall![2].revision).toBe(4);
    expect(layersSent(service.updateStyle.mock.lastCall![2].document)).toBe(before + 1);
    await press("Undo");
    expect(isDirty()).toBe(true);
  });

  it("go through the conflict dialog when the style was saved elsewhere meanwhile", async () => {
    await press("Text");
    await unmount();
    await open({ style: stored(5) });
    expect(dialog()?.textContent).toContain("The style was changed in another tab");
    await press("Close");
    expect(isDirty()).toBe(true);
  });

  it("are gone after a save, after undoing them and after leaving on purpose", async () => {
    service.updateStyle.mockResolvedValue(stored(5));
    await press("Text");
    await press("Undo");
    expect(readDraft(3, 1)).toBeUndefined();

    await press("Text");
    expect(readDraft(3, 1)).toBeDefined();
    await press("Save");
    expect(readDraft(3, 1)).toBeUndefined();

    await press("Text");
    await press("Back to styles");
    await press("Leave");
    expect(readDraft(3, 1)).toBeUndefined();
  });

  it("do not come back when their save was answered after the editor was left", async () => {
    const answer = pending<CastStyle>();
    service.updateStyle.mockReturnValue(answer.promise);
    await press("Text");
    await press("Save");
    await unmount();
    expect(readDraft(3, 1)).toBeDefined();
    answer.resolve(stored(5));
    await settle();
    expect(readDraft(3, 1)).toBeUndefined();
  });
});

describe("a style deleted elsewhere", () => {
  it("keeps what was drawn after the copy was sent, when the editor was left and opened again", async () => {
    const answer = pending<CastStyle>();
    service.updateStyle.mockRejectedValue(new ApiError(404, [{ msg: "gone", code: "not_found" }]));
    service.createStyle.mockReturnValue(answer.promise);
    await press("Text");
    await press("Save");
    await press("Save as new");
    await unmount();
    await open();
    await press("Text");
    answer.resolve({ ...style, id: 9 });
    await settle();
    expect(readDraft(3, 1)?.state.document.scenes.match.layers).toHaveLength(before + 2);
    expect(push).not.toHaveBeenCalled();
  });

  it("offers to save the edits as a new style", async () => {
    service.updateStyle.mockRejectedValue(new ApiError(404, [{ msg: "gone", code: "not_found" }]));
    service.createStyle.mockResolvedValue({ ...style, id: 9 });
    await press("Text");
    await press("Save");
    expect(dialog()?.textContent).toContain("This style was deleted");
    expect(dialog()?.textContent).not.toContain("Load the new version");
    await press("Save as new");
    expect(layersSent(service.createStyle.mock.lastCall![1].document)).toBe(before + 1);
    expect(push).toHaveBeenCalledWith("/admin/settings/cast/9");
  });
});

describe("work that ends after something else was opened", () => {
  const asset = (kind: CastAsset["kind"], id = 7) =>
    ({ id, kind, name: `file-${id}`, url: "https://files.test/x", size_bytes: 1 }) as CastAsset;
  const font = () => new File(["x"], "Moon.woff2");
  const FONTS = ".woff2,.ttf,.otf";
  const sentLayers = () => service.updateStyle.mock.lastCall![2].document.scenes;

  beforeEach(() => service.updateStyle.mockResolvedValue(stored(5)));

  it("puts an uploaded font on the layer it was chosen for, keeping what changed since", async () => {
    const upload = pending<CastAsset>();
    service.uploadAsset.mockReturnValue(upload.promise);
    await press("Text");
    await chooseFile(FONTS, font());
    await press("Right");
    await press("Text");
    await press("Break");
    upload.resolve(asset("font"));
    await settle();
    await press("Save");
    const [first, second] = sentLayers().match.layers.slice(-2);
    expect(first.style).toMatchObject({ font: "asset:7", align: "right" });
    expect(second.style.font).toBe("onest");
  });

  it("drops the font of a layer that is gone", async () => {
    const upload = pending<CastAsset>();
    service.uploadAsset.mockReturnValue(upload.promise);
    await press("Text");
    await chooseFile(FONTS, font());
    await press("Delete layer");
    upload.resolve(asset("font"));
    await settle();
    await press("Save");
    expect(JSON.stringify(sentLayers())).not.toContain("asset:7");
  });

  it("does not take a new layer for the undone one the font was meant for", async () => {
    const upload = pending<CastAsset>();
    service.uploadAsset.mockReturnValue(upload.promise);
    await press("Text");
    await chooseFile(FONTS, font());
    await press("Undo");
    await press("Text");
    upload.resolve(asset("font"));
    await settle();
    await press("Save");
    expect(sentLayers().match.layers).toHaveLength(before + 1);
    expect(JSON.stringify(sentLayers())).not.toContain("asset:7");
  });

  it("adds a picture to the scene it was picked on", async () => {
    await unmount();
    dropDraft(3, 1);
    service.listAssets.mockResolvedValue([asset("image")]);
    const images: { onload?: () => void; naturalWidth: number; naturalHeight: number }[] = [];
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 100;
        naturalHeight = 50;
        constructor() {
          images.push(this);
        }
      }
    );
    await open();
    await press("Picture");
    await press("file-7");
    await press("Break");
    await act(async () => images.at(-1)!.onload!());
    vi.unstubAllGlobals();
    await settle();
    await press("Save");
    expect(sentLayers().match.layers.at(-1)).toMatchObject({ asset_id: 7, w: 100, h: 50 });
    expect(sentLayers().pause).toEqual(TEMPLATE_DOCUMENT.scenes.pause);
  });

  describe("a picture for the cards of a bracket", () => {
    const IMAGES = "image/png,image/webp,image/jpeg,image/gif";
    const image = () => new File(["x"], "card.png", { type: "image/png" });
    const picture = () =>
      sentLayers().bracket.layers.find(({ type }: CastLayer) => type === "bracket");
    /** Starts an upload for one of the two pictures; it ends when the test says so. */
    const upload = async (row: string) => {
      const answer = pending<CastAsset>();
      service.uploadAsset.mockReturnValueOnce(answer.promise);
      await press(`${row}: choose a picture`);
      await chooseFile(IMAGES, image());
      return answer;
    };

    beforeEach(async () => {
      await unmount();
      dropDraft(3, 1);
      service.listAssets.mockResolvedValue([asset("image", 8)]);
      await open();
      await press("Bracket");
      await press("Bracket or table");
    });

    it("does not replace one chosen after the upload began, even from another layer in between", async () => {
      const late = await upload("Own picture");
      await press("Tournament logo");
      await press("Bracket or table");
      await press("Own picture: choose a picture");
      await press("file-8");
      late.resolve(asset("image"));
      await settle();
      await press("Save");
      expect(picture().card_asset_id).toBe(8);
    });

    it("does not bring back one that was taken away", async () => {
      const late = await upload("Picture on air");
      await press("file-8");
      await press("Picture on air: remove the picture");
      late.resolve(asset("image"));
      await settle();
      await press("Own picture: choose a picture");
      await press("file-8");
      await press("Save");
      expect(picture()).toMatchObject({ card_asset_id: 8, live_asset_id: null });
    });

    it("lands when only something else was changed meanwhile", async () => {
      const late = await upload("Own picture");
      await press("Picture on air: choose a picture");
      await press("file-8");
      late.resolve(asset("image"));
      await settle();
      await press("Save");
      expect(picture()).toMatchObject({ card_asset_id: 7, live_asset_id: 8 });
    });
  });

  describe("the file of the transition", () => {
    const IMAGES = "image/png,image/webp,image/jpeg,image/gif";
    const transition = () => service.updateStyle.mock.lastCall![2].document.transition;

    beforeEach(async () => {
      await unmount();
      dropDraft(3, 1);
      service.listAssets.mockResolvedValue([asset("image", 8), asset("video", 9)]);
      await open();
    });

    it("is a picture or a video in its place, and only a video has a moment to set", async () => {
      await press("Picture in the middle: choose a picture");
      await press("file-8");
      expect(document.body.textContent).not.toContain("Scene change, ms");
      await press("Own video: choose a video");
      await press("file-9");
      expect(document.body.textContent).toContain("Scene change, ms");
      expect(control("Picture in the middle: choose a picture")).toBeDefined();
      await press("Save");
      expect(transition()).toEqual({ asset_id: 9, switch_ms: 750 });
      await press("Own video: remove the video");
      await press("Save");
      expect(transition().asset_id).toBeNull();
    });

    it("still becomes the uploaded one when only the moment was changed meanwhile", async () => {
      await press("Own video: choose a video");
      await press("file-9");
      const late = pending<CastAsset>();
      service.uploadAsset.mockReturnValueOnce(late.promise);
      await press("Own video: replace the video");
      await chooseFile("video/webm", new File(["x"], "doors.webm", { type: "video/webm" }));
      const label = [...document.querySelectorAll("label")].find((node) => node.textContent === "Scene change, ms");
      const moment = document.getElementById(label!.htmlFor) as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(moment, "900");
        moment.dispatchEvent(new Event("input", { bubbles: true }));
      });
      late.resolve(asset("video"));
      await settle();
      await press("Save");
      expect(transition()).toEqual({ asset_id: 7, switch_ms: 900 });
    });

    it("stays the one chosen last when an upload from before ends, whatever scene is open by then", async () => {
      const late = pending<CastAsset>();
      service.uploadAsset.mockReturnValueOnce(late.promise);
      await press("Picture in the middle: choose a picture");
      await chooseFile(IMAGES, new File(["x"], "logo.png", { type: "image/png" }));
      await press("Bracket");
      await press("Own video: choose a video");
      await press("file-9");
      late.resolve(asset("image"));
      await settle();
      await press("Save");
      expect(transition().asset_id).toBe(9);
    });
  });

  it("does not put an uploaded font over one chosen after it", async () => {
    const upload = pending<CastAsset>();
    service.uploadAsset.mockReturnValue(upload.promise);
    await press("Text");
    await chooseFile(FONTS, font());
    const label = [...document.querySelectorAll("label")].find(
      (node) => node.textContent === "Font"
    );
    await press(document.getElementById(label!.htmlFor)!);
    await press("Inter");
    upload.resolve(asset("font"));
    await settle();
    await press("Save");
    expect(sentLayers().match.layers.at(-1).style.font).toBe("inter");
  });

  it("refuses a picture where a font is needed, before and after the upload", async () => {
    await press("Text");
    await chooseFile(FONTS, new File(["x"], "logo.png", { type: "image/png" }));
    expect(service.uploadAsset).not.toHaveBeenCalled();
    service.uploadAsset.mockResolvedValue(asset("image"));
    await chooseFile(FONTS, font());
    expect(toast.apiError).toHaveBeenCalledTimes(2);
    await press("Save");
    expect(JSON.stringify(sentLayers())).not.toContain("asset:7");
  });
});

describe("a caption at its limit", () => {
  const field = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
  const type = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field(),
        text
      );
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("keeps the whole text and says why an insertion was not made", async () => {
    const full = "x".repeat(300);
    await press("Text");
    await type(full);
    await type(`{Map}${full}`);
    expect(field().value).toBe(full);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("300");
  });
});

it("ignores the keyboard while the window is too narrow to show the canvas", async () => {
  await press("Text");
  await unmount();
  screen.wide = false;
  await open();
  await key({ key: "Backspace" });
  expect(readDraft(3, 1)!.state.document.scenes.match.layers).toHaveLength(before + 1);
});

describe("a style changed in another tab", () => {
  beforeEach(async () => {
    service.updateStyle.mockRejectedValue(
      new ApiError(409, [{ msg: "changed", code: "cast_style_changed" }])
    );
    await press("Text");
    await press("Save");
  });

  it("keeps the edits when the dialog is closed", async () => {
    await press("Close");
    expect(isDirty()).toBe(true);
    expect(onReload).not.toHaveBeenCalled();
    await press("Save");
    expect(layersSent(service.updateStyle.mock.lastCall![2].document)).toBe(before + 1);
  });

  it("saves the edits as a new style and opens it", async () => {
    service.createStyle.mockResolvedValue({ ...style, id: 9 });
    await press("Save as new");
    const [workspaceId, created] = service.createStyle.mock.lastCall!;
    expect(workspaceId).toBe(3);
    expect(created.name).toBe("Winter, my changes");
    expect(layersSent(created.document)).toBe(before + 1);
    expect(push).toHaveBeenCalledWith("/admin/settings/cast/9");
  });

  it("stays until the new style is stored, so nothing can be drawn in between", async () => {
    const answer = pending<CastStyle>();
    service.createStyle.mockReturnValue(answer.promise);
    await press("Save as new");
    await key({ key: "Escape" });
    await act(
      async () =>
        void dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    );
    expect(dialog()).not.toBeNull();
    expect(() => control("Close")).toThrow();
    answer.resolve({ ...style, id: 9 });
    await settle();
    expect(push).toHaveBeenCalledWith("/admin/settings/cast/9");
  });

  it("loads the new version only when asked, and keeps the edits when that fails", async () => {
    const answer = pending<void>();
    onReload.mockReturnValue(answer.promise);
    await press("Load the new version");
    expect(onReload).toHaveBeenCalledOnce();
    expect(control("Save as new")).toHaveProperty("disabled", true);
    answer.reject(new Error("offline"));
    await settle();
    expect(toast.apiError).toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    expect(isDirty()).toBe(true);
  });
});

describe("leaving", () => {
  it("warns while there is something to lose", async () => {
    await press("Text");
    const link = control("Back to styles");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => void link.querySelector("svg")!.parentElement!.dispatchEvent(click));
    await settle();
    expect(click.defaultPrevented).toBe(true);
    expect(push).not.toHaveBeenCalled();
    await press("Leave");
    expect(push).toHaveBeenCalledWith("/admin/settings/cast");
  });
});

describe("the plate", () => {
  it("is on the canvas only while its layer is selected", async () => {
    expect(drawn.plate).toBeNull();
    await press("Pop-up banner");
    expect(drawn.plate?.title).toContain("5 wins in a row");
    expect(document.body.textContent).toContain("only for a few seconds");
    await press("Series maps");
    expect(drawn.plate).toBeNull();
    expect(document.body.textContent).not.toContain("only for a few seconds");
  });
});

it("remembers for each scene what it is previewed with, and changes nothing in the style", async () => {
  await press("Results");
  expect(drawn.phases.at(-1)).toBe("map");
  await press("Champion");
  expect(drawn.phases.at(-1)).toBe("champion");
  await press("Draft");
  expect(drawn.phases.at(-1)).toBe("pick");
  await press("Break");
  expect(drawn.phases.at(-1)).toBe("onAir");
  await press("Results");
  expect(drawn.phases.at(-1)).toBe("champion");
  expect(isDirty()).toBe(false);
});

it("saves the motion switch and takes it back with undo", async () => {
  service.updateStyle.mockResolvedValue(stored(5));
  const label = [...document.querySelectorAll("label")].find(
    (node) => node.textContent === "Motion"
  )!;
  await press(document.getElementById(label.htmlFor)!);
  await press("Save");
  expect(service.updateStyle.mock.lastCall![2].document.motion).toBe(false);
  await press("Undo");
  expect(isDirty()).toBe(true);
  await press("Save");
  expect(service.updateStyle.mock.lastCall![2].document.motion).toBe(true);
});

describe("the address of one layer", () => {
  const address = () => document.querySelector<HTMLInputElement>("input[readonly]");
  const shown = () => document.body.textContent!;

  it("names the selected layer, its scene and the size of its source", async () => {
    expect(address()).toBeNull();
    await press("Bracket");
    await press("Bracket or table");
    const layer = TEMPLATE_DOCUMENT.scenes.bracket.layers.find(({ type }) => type === "bracket")!;
    expect(address()!.value).toBe(`${window.location.origin}/cast/3/bracket?layer=${layer.id}`);
    expect(shown()).toContain(`${layer.w}×${layer.h}`);
  });

  it("says when the layer is not saved yet, and stops once it is", async () => {
    cast.state = { style_id: 1 };
    service.updateStyle.mockResolvedValue(stored(5));
    await press("Text");
    expect(shown()).toContain("The address shows what is saved");
    await press("Save");
    await press("Save on air");
    expect(address()).not.toBeNull();
    expect(shown()).not.toContain("The address shows");
  });

  it("says when this style was saved somewhere else since it was opened", async () => {
    cast.state = { style_id: 1, style_revision: 4 };
    service.updateStyle.mockResolvedValue(stored(5));
    await press("Text");
    await press("Save");
    await press("Save on air");
    // The broadcast has not heard of the save yet: that is not a newer version.
    expect(shown()).not.toContain("The address shows");
    cast.state = { style_id: 1, style_revision: 6 };
    await press("Make a copy");
    expect(shown()).toContain("The address shows a newer version");
  });

  it("says when another style is on air", async () => {
    await press("Text");
    expect(shown()).toContain("The address shows the style of the tournament on air");
  });
});
