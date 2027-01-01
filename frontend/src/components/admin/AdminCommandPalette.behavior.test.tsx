// @vitest-environment happy-dom
//
// The admin ⌘K with cmdk's own scorer and the real messages: settings rows rank first for the words an organizer
// types, open their section and point at their row, stay hidden without the right to them, and leaving a page with
// unsaved edits asks first.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AdminCommandPalette, useCommandPalette } from "@/components/admin/AdminCommandPalette";
import { adminNavigationGroups } from "@/components/admin/admin-navigation";
import { SettingGroup, SettingRow } from "@/components/kit/SettingRow";
import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { SaveBar } from "@craazzzyyfoxx/admin-kit/kit/SaveBar";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { push, revealSetting, getTournament, denied } = vi.hoisted(() => ({
  push: vi.fn(),
  revealSetting: vi.fn(),
  getTournament: vi.fn(),
  denied: new Set<string>()
}));
let pathname: string;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams()
}));
// The real helper, watched: the discard test follows it to the row.
vi.mock("@/lib/reveal-setting", async (importOriginal) => {
  const actual = await importOriginal<{ revealSetting: (anchor: unknown) => void }>();
  revealSetting.mockImplementation(actual.revealSetting);
  return { revealSetting };
});
vi.mock("@/services/admin.service", () => ({ default: { getTournament } }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    canAccessAdminRoute: () => true,
    canAccessPermission: (permission: string) => !denied.has(permission),
    canUseCapability: (capability: string) => !denied.has(capability),
    isSuperuser: false
  })
}));

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
const onOpenChange = vi.fn();
const onPicked = vi.fn();

async function open(locale: "ru" | "en", page?: ReactNode, shown = true) {
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale={locale} messages={locale === "ru" ? ru : en} timeZone="UTC">
        <QueryClientProvider client={client}>
          {page}
          <AdminCommandPalette groups={adminNavigationGroups} open={shown} onOpenChange={onOpenChange} onPicked={onPicked} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
}

async function search(query: string) {
  const input = document.querySelector<HTMLInputElement>("[cmdk-input]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const items = () => [...document.querySelectorAll<HTMLElement>("[cmdk-item]")];
const results = () => items().map((item) => item.textContent);

async function pick(text: string) {
  const item = items().find((candidate) => candidate.textContent?.includes(text))!;
  await act(async () => item.click());
}

beforeEach(() => {
  pathname = "/admin/tournaments/7/overview";
  denied.clear();
  vi.clearAllMocks();
  push.mockReset();
  getTournament.mockResolvedValue({ id: 7, workspace_id: 3, flow_nodes: [] });
  useAccountSettingsModalStore.setState({ isOpen: false, activeTab: "profile", sectionOpen: false });
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it.each([
  ["ru", "публикация", "Скрыт от публики (предпросмотр)"],
  ["en", "публикация", "Hidden from the public (preview)"],
  ["ru", "очки за победу", "Очков за победу"],
  ["en", "очки за победу", "Points per win"],
  ["ru", "points per win", "Очков за победу"],
  ["en", "points per win", "Points per win"]
] as const)("%s: «%s» finds its row first or second", async (locale, query, label) => {
  await open(locale);
  await search(query);
  expect(results().slice(0, 2).join("\n")).toContain(label);
});

it("opens the tournament section and points at the row", async () => {
  await open("en");
  await search("publish");
  await pick("Hidden from the public (preview)");
  expect(push).toHaveBeenCalledWith("/admin/tournaments/7/settings/preview#visibility");
  expect(revealSetting).toHaveBeenCalledWith({
    group: "visibility",
    row: "settings-is-hidden",
    path: "/admin/tournaments/7/settings/preview"
  });
  expect(onOpenChange).toHaveBeenCalledWith(false);
  // The phone's menu, which holds the palette, closes: the row is not left behind it.
  expect(onPicked).toHaveBeenCalled();
});

it("opens the account section and points at the row", async () => {
  await open("en");
  await search("points per win");
  await pick("Points per win");
  expect(useAccountSettingsModalStore.getState()).toMatchObject({ isOpen: true, activeTab: "mixes", sectionOpen: true });
  expect(revealSetting).toHaveBeenCalledWith({ group: "mixes-balancing", row: "mix-points-per-win" });
  expect(onPicked).toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
});

it("offers tournament settings only inside a tournament", async () => {
  pathname = "/admin/workspaces/7/general";
  await open("en");
  await search("publish");
  expect(results().join()).not.toContain("Hidden from the public (preview)");
  expect(getTournament).not.toHaveBeenCalled();
});

it("offers no tournament setting the reader may not open", async () => {
  denied.add("match.update").add("cast.style");
  await open("en");
  const text = results().join();
  expect(text).toContain("Tournament name");
  expect(text).not.toContain(en.pickBan.admin.maps.title);
  expect(text).not.toContain(en.cast.styles.tournament.label);
  // No registration in this tournament, let alone one of teams.
  expect(text).not.toContain(en.registrationFormAdmin.status.autoApproveLabel);
  expect(text).not.toContain(en.registrationFormAdmin.page.team.maxSubstitutes);
});

it("offers no tournament setting without tournament.update", async () => {
  denied.add("tournament.update");
  await open("en");
  expect(getTournament).toHaveBeenCalled();
  expect(results().join()).not.toContain("Tournament name");
});

it("offers no account setting an administrator denied", async () => {
  denied.add("account.rename");
  await open("en");
  expect(results().join()).not.toContain(en.accountSettings.name.label);
  expect(results().join()).toContain(en.accountSettings.avatar.title);
});

/** Two pages of the hub: a form with an unsaved name, and the page of the hidden switch. */
function Hub() {
  const [name, setName] = useState("Cup edited");
  const [path, setPath] = useState("/form");
  push.mockImplementation((href: string) => {
    window.history.pushState(null, "", href);
    setPath(href);
  });
  return path === "/form" ? (
    <>
      <Input id="name" value={name} onChange={(event) => setName(event.target.value)} />
      <SaveBar dirty={name !== "Cup"} summary="1 change" onSave={vi.fn()} onDiscard={() => setName("Cup")} />
    </>
  ) : (
    <SettingGroup id="visibility" title="Visibility">
      <SettingRow htmlFor="settings-is-hidden" label="Hidden">
        <Input id="settings-is-hidden" />
      </SettingRow>
    </SettingGroup>
  );
}

const prompt = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const marked = () => document.querySelector("[data-setting-found]")?.getAttribute("data-setting") ?? null;
const later = (ms: number) =>
  act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
  });

async function answerPrompt(index: 0 | 1) {
  const button = prompt()!.querySelectorAll("button")[index];
  await act(async () => {
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    button.click();
  });
}

async function pickOverUnsavedEdits() {
  window.history.replaceState(null, "", "/form");
  await open("en", <Hub />);
  await search("publish");
  await pick("Hidden from the public (preview)");
  // The palette's own dialog is gone by the time the prompt is read; the test keeps `open` fixed otherwise.
  await open("en", <Hub />, false);
  expect(push).not.toHaveBeenCalled();
  expect(prompt()).not.toBeNull();
  // Longer than one look around: an open prompt is not taken for the page.
  await later(300);
}

it("keeps the edits, and points at nothing, when the reader stays", async () => {
  await pickOverUnsavedEdits();
  await answerPrompt(0);
  await later(500);
  expect(push).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLInputElement>("#name")?.value).toBe("Cup edited");
  expect(marked()).toBeNull();
});

it("reaches the row when the reader discards the edits", async () => {
  await pickOverUnsavedEdits();
  await answerPrompt(1);
  await later(500);
  expect(push).toHaveBeenCalledWith("/admin/tournaments/7/settings/preview#visibility");
  expect(marked()).toBe("settings-is-hidden");
});

/** The sidebar's half: the shortcut and the palette it opens. */
function Shortcut() {
  const { open: opened, setOpen } = useCommandPalette();
  return <AdminCommandPalette groups={adminNavigationGroups} open={opened} onOpenChange={setOpen} onPicked={onPicked} />;
}

const field = () => document.querySelector<HTMLInputElement>("[cmdk-input]");
/** Ctrl+K as a Russian layout types it, or with `over` on top. */
const press = (target: EventTarget = document.body, over: KeyboardEventInit = {}) =>
  act(
    async () =>
      void target.dispatchEvent(
        new KeyboardEvent("keydown", { code: "KeyK", key: "л", ctrlKey: true, bubbles: true, cancelable: true, ...over })
      )
  );

async function mountShortcut() {
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <QueryClientProvider client={client}>
          <Input id="name" />
          <Shortcut />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
}

it("opens on Ctrl+K and closes on it from its own field, on either layout", async () => {
  await mountShortcut();
  for (const key of ["л", "k"]) {
    await press();
    expect(field()).not.toBeNull();
    await press(field()!, { key });
    expect(field()).toBeNull();
  }
});

it("does not open over the account settings, whose unsaved name a pick would drop", async () => {
  await mountShortcut();
  useAccountSettingsModalStore.setState({ isOpen: true });
  await press();
  expect(field()).toBeNull();
});

it("leaves other shortcuts, a text field's Ctrl+K and a handled key alone", async () => {
  await mountShortcut();
  await press(document.body, { shiftKey: true });
  await press(document.body, { altKey: true });
  await press(document.querySelector("#name")!);
  const handle = (event: Event) => event.preventDefault();
  document.body.addEventListener("keydown", handle);
  await press();
  document.body.removeEventListener("keydown", handle);
  expect(field()).toBeNull();
});
