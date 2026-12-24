// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CastAsset } from "@/types/cast.types";
import { mount, press, settle, unmount } from "./__fixtures__/dom";

const service = vi.hoisted(() => ({ listAssets: vi.fn(), uploadAsset: vi.fn() }));
vi.mock("@/services/cast.service", () => ({ default: service }));

import { useStyleAssets, useUploadAsset } from "./useCastAssets";

const file = (id: number) => ({ id, kind: "image", name: `file-${id}` }) as CastAsset;
const onUploaded = vi.fn();
const own = [file(1)];
let picked: File;

function Library() {
  const assets = useStyleAssets(3, own);
  const upload = useUploadAsset(3);
  return (
    <>
      <p>{assets.map(({ name }) => name).join(", ")}</p>
      <button onClick={() => upload.mutate({ file: picked, kind: "image", onUploaded })}>
        Add
      </button>
    </>
  );
}
const listed = () => document.querySelector("p")?.textContent;

beforeEach(() => {
  vi.clearAllMocks();
  picked = new File(["x"], "a.png", { type: "image/png" });
  service.uploadAsset.mockResolvedValue(file(2));
});
afterEach(unmount);

it("keeps an uploaded file when a list asked for before it arrives later", async () => {
  let answerFirst!: (assets: CastAsset[]) => void;
  service.listAssets
    .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
    .mockResolvedValue([file(3), file(2), file(1)]);
  await mount(<Library />);
  await press("Add");
  await act(async () => answerFirst([file(1)]));
  await settle();
  expect(listed()).toBe("file-3, file-2, file-1");
  expect(onUploaded).toHaveBeenCalledWith(file(2));
});

it("knows an uploaded file beside the style's own when the library cannot be read", async () => {
  service.listAssets.mockRejectedValue(new Error("offline"));
  await mount(<Library />);
  expect(listed()).toBe("file-1");
  await press("Add");
  expect(listed()).toBe("file-2, file-1");
});

it("judges a file without a type by its extension", async () => {
  service.listAssets.mockResolvedValue([]);
  await mount(<Library />);
  picked = new File(["x"], "Frame.WEBP");
  await press("Add");
  expect(service.uploadAsset).toHaveBeenCalledOnce();
  picked = new File(["x"], "Frame.psd");
  await press("Add");
  expect(service.uploadAsset).toHaveBeenCalledOnce();
});
