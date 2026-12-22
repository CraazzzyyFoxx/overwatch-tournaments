// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useWorkspaceStore } from "@/stores/workspace.store";
import { CurrentWorkspaceSection } from "./sectionMounts";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useParams: () => ({}) }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/kit/SettingsContinuation", () => ({
  SettingsContinuation: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useUnsavedReporter: () => undefined
}));
// Any section that keeps what was typed in it, as every one of them does.
vi.mock("./DiscordSection", () => ({
  DiscordSection: function Draft({ workspaceId }: { workspaceId: number }) {
    const [typed] = useState(`typed in ${workspaceId}`);
    return <output>{typed}</output>;
  }
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

it("drops the draft of the workspace that was left", async () => {
  useWorkspaceStore.setState({ currentWorkspaceId: 7 });
  await act(async () => root.render(<CurrentWorkspaceSection section="discord" />));
  expect(container.textContent).toBe("typed in 7");

  await act(async () => useWorkspaceStore.setState({ currentWorkspaceId: 8 }));

  expect(container.textContent).toBe("typed in 8");
});
