// @vitest-environment happy-dom
//
// What a result is worth, said above the result buttons and in the mix settings:
//
//  1. each case has its own line -- points on, off, the ranker, somebody else's mix -- and only the host gets a control;
//  2. the edit happens in place: Enter writes once, Escape writes nothing, a refused number stays to be tried again;
//  3. a keyboard reader comes back to the control they opened it from.
import { NextIntlClientProvider } from "next-intl";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { CustomGame, CustomGameSettings } from "@/services/custom-game.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";

import { MixPointsLine } from "./MixPointsLine";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const onSave = vi.fn();
const roots: Root[] = [];

type Options = { settings?: Partial<CustomGameSettings>; host?: boolean; hostName?: string | null; locale?: "en" | "ru" };

/** The mix as its page holds it: an accepted write changes the number the line reads. */
function Page({ settings, host = true, hostName = "Kestrel" }: Options) {
  const [points, setPoints] = useState(settings?.points_per_win ?? 0);
  const game = {
    host_display_name: hostName,
    settings: { rating_mode: "points", ...settings, points_per_win: points }
  } as CustomGame;
  const write = async (next: number) => {
    await onSave(next);
    setPoints(next);
  };
  return <MixPointsLine game={game} onSetPoints={host ? write : null} />;
}

async function mount(options: Options = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const locale = options.locale ?? "en";
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale={locale} messages={locale === "ru" ? ru : en}>
        <Page {...options} />
      </NextIntlClientProvider>
    )
  );
  return container;
}

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === name
  );
const field = () => document.querySelector("input");

async function press(name: string) {
  const node = button(name);
  if (!node) throw new Error(`Expected the button ${name}`);
  await act(async () => node.click());
}

async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), value);
    field()?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Enter in a one-field form is the form's submit, which happy-dom leaves to the test. */
const enter = () => act(async () => field()?.form?.requestSubmit());
const escape = () =>
  act(async () => {
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

beforeEach(() => {
  onSave.mockReset().mockResolvedValue(undefined);
  useAccountSettingsModalStore.setState({ isOpen: false, activeTab: "profile" });
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("what the line says", () => {
  it.each([
    ["en", "Per match: winners +50, losers −50", "Change"],
    ["ru", "За матч: победителям +50, проигравшим −50", "Изменить"]
  ] as const)("names both sides while points are on (%s)", async (locale, line, control) => {
    const scope = await mount({ settings: { points_per_win: 50 }, locale });

    expect(scope.querySelector("p")?.textContent?.replaceAll("\u00a0", " ")).toBe(line);
    expect(button(control)).toBeDefined();
  });

  it("says that points are off, and offers 50", async () => {
    const scope = await mount();
    expect(scope.textContent).toContain("Matches give no points");

    await press("Turn on");
    expect(field()?.value).toBe("50");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("leaves the ranker's numbers to the ranker and links its host to the setting", async () => {
    const scope = await mount({ settings: { rating_mode: "ranker" } });
    expect(scope.textContent).toContain("The ranker moves the ranks, each player by their own amount");
    expect(button("Turn on")).toBeUndefined();

    await press("Account settings, Mixes");
    expect(useAccountSettingsModalStore.getState()).toMatchObject({ isOpen: true, activeTab: "mixes" });
  });

  it("shows a co-host the number and whose it is, with nothing to press", async () => {
    const scope = await mount({ settings: { points_per_win: 50 }, host: false });
    expect(scope.textContent?.replaceAll("\u00a0", " ")).toContain("winners +50, losers −50");
    expect(scope.textContent).toContain("The points are set by the host, Kestrel");

    const unnamed = await mount({ host: false, hostName: null });
    expect(unnamed.textContent).toContain("The points are set by the host");

    const ranker = await mount({ settings: { rating_mode: "ranker" }, host: false });
    expect(ranker.textContent).toContain("The ranker moves the ranks");
    expect(document.querySelector("button")).toBeNull();
  });
});

describe("the host's edit", () => {
  it("writes once on Enter, shows the new number and hands the focus back", async () => {
    const scope = await mount({ settings: { points_per_win: 50 } });
    await press("Change");
    expect(document.activeElement).toBe(field());
    expect(scope.textContent).toContain("Applies from the next result");

    await type("75");
    await enter();

    expect(onSave.mock.calls).toEqual([[75]]);
    expect(scope.textContent?.replaceAll("\u00a0", " ")).toContain("winners +75, losers −75");
    expect(document.activeElement).toBe(button("Change"));
  });

  it("turns the points off with an emptied field, and stops at 1000", async () => {
    const scope = await mount({ settings: { points_per_win: 50 } });
    await press("Change");
    await type("");
    await enter();
    expect(scope.textContent).toContain("Matches give no points");

    await press("Turn on");
    await type("5000");
    await enter();
    expect(onSave.mock.calls).toEqual([[0], [1000]]);
  });

  it("writes nothing on Escape, nor for the number already there", async () => {
    const scope = await mount({ settings: { points_per_win: 50 } });
    await press("Change");
    await type("75");
    await escape();
    expect(scope.textContent?.replaceAll("\u00a0", " ")).toContain("winners +50");
    expect(document.activeElement).toBe(button("Change"));

    await press("Change");
    await enter();
    expect(field()).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps a refused number to be tried again", async () => {
    onSave.mockRejectedValueOnce(new Error("503"));
    const scope = await mount({ settings: { points_per_win: 50 } });
    await press("Change");
    await type("75");
    await enter();
    expect(field()?.value).toBe("75");

    await enter();
    expect(onSave.mock.calls).toEqual([[75], [75]]);
    expect(scope.textContent?.replaceAll("\u00a0", " ")).toContain("winners +75");
  });
});
