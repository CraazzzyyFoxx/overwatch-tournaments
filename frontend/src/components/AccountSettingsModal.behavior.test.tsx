// @vitest-environment happy-dom
// The `?settings=` deep link (Discord buttons point at /?settings=profile) opens
// the settings dialog only for a signed-in user; a signed-out one gets the login
// dialog that lands back on the same link.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AccountSettingsModal from "@/components/AccountSettingsModal";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import { useAuthProfileStore } from "@/stores/auth-profile.store";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search)
}));

let root: Root;
let container: HTMLElement;

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<AccountSettingsModal />));
}

beforeEach(() => {
  useAuthModalStore.setState({ isOpen: false, nextPath: "/" });
  useAccountSettingsModalStore.setState({ isOpen: false });
  window.history.replaceState({}, "", "/?settings=profile");
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("AccountSettingsModal deep link", () => {
  it("asks a signed-out visitor to sign in and returns to the same tab", async () => {
    useAuthProfileStore.setState({ status: "anonymous", user: undefined });
    await mount();

    expect(useAuthModalStore.getState()).toMatchObject({ isOpen: true, nextPath: "/?settings=profile" });
    expect(useAccountSettingsModalStore.getState().isOpen).toBe(false);
    expect(window.location.search).toBe("");
  });

  it("waits for the session check, then opens settings for a signed-in user", async () => {
    useAuthProfileStore.setState({ status: "loading", user: undefined });
    await mount();
    expect(useAccountSettingsModalStore.getState().isOpen).toBe(false);
    expect(useAuthModalStore.getState().isOpen).toBe(false);

    await act(async () => useAuthProfileStore.setState({ status: "authenticated" }));

    expect(useAccountSettingsModalStore.getState()).toMatchObject({ isOpen: true, activeTab: "profile" });
    expect(useAuthModalStore.getState().isOpen).toBe(false);
  });
});
