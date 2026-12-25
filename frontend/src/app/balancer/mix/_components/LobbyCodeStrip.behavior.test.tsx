// @vitest-environment happy-dom
//
// The lobby's join code, as the room's strip and on a lobby's card: a host's inline edit stores it trimmed and a blank
// one clears it; a reader sees and copies the code, or nothing without one. On the card a host without a code is asked
// for one, which the shared screenshot leaves out.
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
  show(
    <LobbyCodeInline
      lobbyCode={null}
      canWrite
      capturing={false}
      onLobbyCodeChange={onLobbyCodeChange}
      {...props}
    />
  );
  return onLobbyCodeChange;
}

const button = (label: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

/** What opens the editor: the pencil beside a code, or the invitation that stands in for a missing one. */
const opener = () =>
  button("edit") ??
  [...host!.querySelectorAll("button")].find((node) => /^lobbyCode(Add|Placeholder)$/.test(node.textContent ?? ""))!;

async function save(value: string) {
  await act(async () => opener().click());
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

  it("asks a host for a missing code, and shows nothing of it to a viewer or in the screenshot", () => {
    renderInline();
    expect(host!.textContent).toContain("lobbyCodeAdd");
    expect(button("lobbyCodeCopy")).toBeNull();

    renderInline({ canWrite: false });
    expect(host!.childElementCount).toBe(0);

    renderInline({ capturing: true });
    expect(host!.childElementCount).toBe(0);
  });

  it("clears an existing code when the host saves a blank field", async () => {
    const onLobbyCodeChange = renderInline({ lobbyCode: "OLD" });
    await save("  ");
    expect(onLobbyCodeChange).toHaveBeenCalledWith(null);
  });

  it("saves the first code trimmed", async () => {
    const onLobbyCodeChange = renderInline();
    await save(" ABC123 ");

    expect(onLobbyCodeChange).toHaveBeenCalledWith("ABC123");
  });

  it("keeps the typed code in the field when saving it fails", async () => {
    renderInline({ onLobbyCodeChange: vi.fn().mockRejectedValue(new Error("offline")) });
    await save("ABC123");

    expect(host!.querySelector("input")?.value).toBe("ABC123");
  });
});
