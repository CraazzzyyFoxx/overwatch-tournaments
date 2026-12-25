// @vitest-environment happy-dom
//
// The lobby's join code, as the room's strip and inside a card's header: a host's inline edit stores it trimmed and a
// blank one clears it; a reader sees and copies the code, or nothing without one. In the card a host without a code
// opens the field from the menu, and the field reports when it is done.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LobbyCodeInline, LobbyCodeStrip } from "./LobbyCodeStrip";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function show(element: ReactElement) {
  host ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(host);
  act(() => root!.render(element));
}

function render(props: Partial<Parameters<typeof LobbyCodeStrip>[0]> = {}) {
  const onLobbyCodeChange = vi.fn().mockResolvedValue(undefined);
  show(<LobbyCodeStrip lobbyCode={null} canWrite onLobbyCodeChange={onLobbyCodeChange} {...props} />);
  return onLobbyCodeChange;
}

function renderInline(props: Partial<Parameters<typeof LobbyCodeInline>[0]> = {}) {
  const onLobbyCodeChange = vi.fn().mockResolvedValue(undefined);
  const onAddingEnd = vi.fn();
  show(
    <LobbyCodeInline
      lobbyCode={null}
      canWrite
      capturing={false}
      adding={false}
      onAddingEnd={onAddingEnd}
      onLobbyCodeChange={onLobbyCodeChange}
      {...props}
    />
  );
  return { onLobbyCodeChange, onAddingEnd };
}

const button = (label: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

async function save(value: string) {
  await act(async () => button("edit").click());
  await typeAndSave(value);
}

async function typeAndSave(value: string) {
  const input = host!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("save").click());
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("LobbyCodeStrip", () => {
  it("saves the code trimmed, and a blank field clears it", async () => {
    const onChange = render({ lobbyCode: "OLD" });
    await save("  ABC 123 ");
    expect(onChange).toHaveBeenLastCalledWith("ABC 123");

    await save("   ");
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("shows a reader the code, and nothing while there is none", () => {
    render({ canWrite: false, lobbyCode: null });
    expect(host!.textContent).toBe("");

    render({ canWrite: false, lobbyCode: "ABC123" });
    expect(host!.querySelector("input")).toBeNull();
    expect(host!.textContent).toContain("ABC123");
  });
});

describe("LobbyCodeInline", () => {
  it("lets a viewer read and copy the code but not edit it", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    renderInline({ canWrite: false, lobbyCode: "ABC123" });

    expect(host!.textContent).toContain("ABC123");
    expect(button("edit")).toBeNull();
    await act(async () => button("lobbyCodeCopy").click());
    expect(writeText).toHaveBeenCalledWith("ABC123");
    writeText.mockRestore();
  });

  it("shows nothing for a missing code, to a host as well", () => {
    renderInline({ canWrite: false });
    expect(host!.textContent).toBe("");

    renderInline();
    expect(host!.childElementCount).toBe(0);
  });

  it("clears an existing code when the host saves a blank field", async () => {
    const { onLobbyCodeChange } = renderInline({ lobbyCode: "OLD" });
    await save("  ");
    expect(onLobbyCodeChange).toHaveBeenCalledWith(null);
  });

  it("opens in the editor when the host adds a code, and says when it is saved", async () => {
    const { onLobbyCodeChange, onAddingEnd } = renderInline({ adding: true });
    await typeAndSave(" ABC123 ");

    expect(onLobbyCodeChange).toHaveBeenCalledWith("ABC123");
    expect(onAddingEnd).toHaveBeenCalledTimes(1);
  });

  it("says when adding is given up, with nothing saved", async () => {
    const { onLobbyCodeChange, onAddingEnd } = renderInline({ adding: true });
    await act(async () => button("cancel").click());

    expect(onAddingEnd).toHaveBeenCalledTimes(1);
    expect(onLobbyCodeChange).not.toHaveBeenCalled();
  });

  it("keeps the typed code in the field when saving it fails", async () => {
    const { onAddingEnd } = renderInline({
      adding: true,
      onLobbyCodeChange: vi.fn().mockRejectedValue(new Error("offline"))
    });
    await typeAndSave("ABC123");

    expect(host!.querySelector("input")?.value).toBe("ABC123");
    expect(onAddingEnd).not.toHaveBeenCalled();
  });
});
