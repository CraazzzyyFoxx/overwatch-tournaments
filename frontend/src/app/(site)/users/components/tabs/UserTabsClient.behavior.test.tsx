// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import messages from "@/i18n/messages/en.json";
import UserTabsClient from "./UserTabsClient";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let viewer: number | null;
vi.mock("@/hooks/useAuthProfile", () => ({
  useAuthProfile: () => ({
    status: viewer === null ? "anonymous" : "authenticated",
    user: viewer === null ? null : { primaryLinkedPlayer: { playerId: viewer } }
  })
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  usePathname: () => "/users/example",
  useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/components/workspace/scope-pill-store", () => ({ useGameBoundParams: vi.fn() }));
it.each([
  [null, false, true, false],
  [3, false, true, false],
  [1, false, true, true],
  [3, true, true, true],
  [1, true, false, false]
] as const)(
  "shows sessions only with a career and permission (viewer %s, shared %s, career %s)",
  async (id, shared, career, expected) => {
    viewer = id;
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
            <UserTabsClient
              activeTab="sessions"
              playerId={1}
              sessionsVisible={shared}
              showLadder={career}
            >
              {null}
            </UserTabsClient>
          </NextIntlClientProvider>
        )
      );
      const labels = [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
      expect(labels.includes("Sessions")).toBe(expected);
      if (expected) expect(labels.indexOf("Sessions")).toBe(labels.indexOf("Ladder") + 1);
    } finally {
      await act(async () => root.unmount());
    }
  }
);
