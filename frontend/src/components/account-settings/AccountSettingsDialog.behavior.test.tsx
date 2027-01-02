// @vitest-environment happy-dom
//
// A link to one section of the account settings lands on that section: the rail is two tab lists, and focusing a tab
// picks it, so the focus the dialog takes on opening must go to the tab that was asked for.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";

import AccountSettingsDialog from "./AccountSettingsDialog";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => true }));
vi.mock("./AccountSessionsSection", () => ({ default: () => null }));
vi.mock("./DeleteAccountSection", () => ({ default: () => null }));
vi.mock("./FavoritesSection", () => ({ default: () => null }));
vi.mock("./LogDirectorySection", () => ({ LogDirectorySection: () => null }));
vi.mock("./MixBalancerSection", () => ({ default: () => null }));
vi.mock("./MyAccountSection", () => ({ default: () => null, renameKey: ["rename"] }));
vi.mock("./NotificationsSection", () => ({ default: () => null }));
vi.mock("./PrivacySection", () => ({ default: () => null }));

let root: Root;

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

it("opens on the section it was asked for, with the focus on its tab", async () => {
  useAccountSettingsModalStore.getState().open("mixes");
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AccountSettingsDialog />
      </QueryClientProvider>
    )
  );

  expect(useAccountSettingsModalStore.getState().activeTab).toBe("mixes");
  expect(document.activeElement?.textContent).toBe("Mixes");
});
