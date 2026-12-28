// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PlayerAvatar } from "@/components/PlayerAvatar";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ORIGINAL = "/media/avatars/users/138/7cef7729b498.gif";
const SMALL = "/media/avatars/users/138/7cef7729b498.small.webp";

const avatar = (avatar_url: string | null) => <PlayerAvatar user={{ name: "Foxx", avatar_url }} size={24} />;

const image = (container: HTMLElement) => container.querySelector("img");

function settle(container: HTMLElement, type: "load" | "error") {
  act(() => {
    image(container)!.dispatchEvent(new Event(type));
  });
}

describe("PlayerAvatar", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mount(avatarUrl: string | null) {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(avatar(avatarUrl)));
    return { container, rerender: (next: string | null) => act(() => root.render(avatar(next))) };
  }

  it("loads the small copy lazily and shows initials until it is there", () => {
    const { container, rerender } = mount(ORIGINAL);

    expect(image(container)?.getAttribute("src")).toBe(SMALL);
    expect(image(container)?.getAttribute("loading")).toBe("lazy");
    expect(container.textContent).not.toBe("");

    settle(container, "load");
    // Nothing under the picture: it may be transparent.
    expect(container.textContent).toBe("");

    // A row recycled onto another player starts over.
    rerender("https://example.com/other.png");
    expect(image(container)?.getAttribute("src")).toBe("https://example.com/other.png");
    expect(container.textContent).not.toBe("");

    settle(container, "load");
    rerender(null);
    expect(image(container)).toBeNull();
    expect(container.textContent).not.toBe("");
  });

  it("falls back to the original, then to initials", () => {
    const { container } = mount(ORIGINAL);

    settle(container, "error");
    expect(image(container)?.getAttribute("src")).toBe(ORIGINAL);

    settle(container, "error");
    expect(image(container)).toBeNull();
    expect(container.textContent).not.toBe("");
  });

  it("counts a server-rendered picture that loaded before hydration", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(avatar(ORIGINAL));
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(128);

    await act(async () => {
      hydrateRoot(container, avatar(ORIGINAL));
    });

    expect(image(container)?.getAttribute("src")).toBe(SMALL);
    expect(container.textContent).toBe("");
  });
});
