// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import ru from "@/i18n/messages/ru.json";

import { useWorkspaceStore } from "@/stores/workspace.store";

import { EmbedBracket } from "./EmbedBracket";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let managed: number[] = [];
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    canAccessPermission: (permission: string, workspaceId: number) =>
      permission === "tournament.update" && managed.includes(workspaceId)
  })
}));

const tournament = { id: 50, workspace_id: 3, name: 'Кубок "Зима" & <друзья>', is_hidden: false };
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

beforeEach(() => {
  managed = [3];
  useWorkspaceStore.setState({ workspaces: [] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function open(props: Partial<typeof tournament> = {}) {
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="ru" timeZone="UTC" messages={ru}>
        <EmbedBracket tournament={{ ...tournament, ...props }} />
      </NextIntlClientProvider>
    )
  );
  await act(async () => host.querySelector("button")?.click());
}

const values = () => [...document.querySelectorAll("[role=dialog] code")].map((node) => node.textContent ?? "");

it("is only for people who manage the tournament", async () => {
  managed = [4];
  await open();
  expect(host.innerHTML).toBe("");
});

it("hands out the address of this tournament's bracket and a frame that shows the same", async () => {
  await open();
  const [address, code] = values();
  expect(address).toBe(`${window.location.origin}/cast/3/bracket?layer=bracket&tournament=50`);

  // A template's content is inert: the frame is read, not loaded.
  const page = document.createElement("template");
  page.innerHTML = code;
  const frame = page.content.querySelector("iframe");
  expect(frame?.getAttribute("src")).toBe(address);
  expect(frame?.getAttribute("title")).toBe(`Сетка турнира ${tournament.name}`);
});

it.each([
  ["the tournament is hidden", true, false, ["hidden"]],
  ["the community is hidden", false, true, ["hiddenCommunity"]],
  ["both are", true, true, ["hidden", "hiddenCommunity"]],
  ["a guest can see it", false, false, []]
] as const)("warns that the address shows nothing: %s", async (_case, tournamentHidden, communityHidden, expected) => {
  useWorkspaceStore.setState({
    workspaces: [
      { id: 3, is_hidden: communityHidden },
      { id: 4, is_hidden: true }
    ] as never
  });
  await open({ is_hidden: tournamentHidden });
  const text = document.body.textContent ?? "";
  const shown = (["hidden", "hiddenCommunity"] as const).filter((key) => text.includes(ru.bracket.embed[key]));
  expect(shown).toEqual(expected);
});
