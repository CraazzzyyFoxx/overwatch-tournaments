// @vitest-environment happy-dom

import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Dialog } from "@craazzzyyfoxx/admin-kit/ui/dialog";
import messages from "@/i18n/messages/en.json";
import type { CustomGame } from "@/services/custom-game.service";
import { pressEnter } from "@/test/press-enter";

import { PickupCreateMixDialog } from "./PickupCreateMixDialog";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function sampleGame(id: number, name: string): CustomGame {
  return {
    id,
    workspace_id: 1,
    discipline: "overwatch",
    host_user_id: 10,
    co_hosts: [],
    host_display_name: "HostGuy#1234",
    name,
    status: "completed",
    settings: {
      points_per_win: 0,
      rating_mode: "points",
      team_names: {},
      workspace_discord_channel_id: null
    },
    created_at: "2026-01-01T00:00:00Z",
    lobby_count: 1,
    lobbies: [
      {
        lobby_index: 0,
        selected_variant_index: 0,
        next_map_id: null,
        balanced_at: null
      },
    ],
    self_signup: "closed",
    self_role_edit: false,
    roster_shape: null,
    matches_count: 5,
    last_match_at: null
  };
}

const mounts: { root: Root; container: HTMLDivElement }[] = [];

afterEach(() => {
  for (const { root, container } of mounts.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  document.body.innerHTML = "";
});

async function mount(
  games: CustomGame[] = [],
  props: {
    creating?: boolean;
    onCreate?: (
      name: string,
      cloneFromGameId: number | null,
      workspaceId: number,
      discipline: string,
      startsAt: string | null
    ) => Promise<unknown>;
    onClose?: () => void;
    scopedWorkspaceId?: number | null;
    fixedDiscipline?: string | null;
    repeat?: CustomGame;
  } = {}
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounts.push({ root, container });
  const onCreate = props.onCreate ?? vi.fn().mockResolvedValue(undefined);
  const onClose = props.onClose ?? vi.fn();

  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <Dialog open={true}>
          <PickupCreateMixDialog
            games={games}
            workspaces={[
              { id: 1, name: "Alpha", disciplines_enabled: ["overwatch", "lol"] },
              { id: 2, name: "Beta", disciplines_enabled: ["overwatch"] }
            ]}
            disciplines={[
              { code: "overwatch", name: "Overwatch" },
              { code: "lol", name: "League of Legends" }
            ]}
            fixedDiscipline={props.fixedDiscipline === undefined ? "overwatch" : props.fixedDiscipline}
            scopedWorkspaceId={props.scopedWorkspaceId === undefined ? 1 : props.scopedWorkspaceId}
            repeat={props.repeat}
            creating={props.creating ?? false}
            onCreate={onCreate}
            onClose={onClose}
          />
        </Dialog>
      </NextIntlClientProvider>
    );
  });
  return { scope: document.body, onCreate, onClose };
}

const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

async function typeInto(field: HTMLInputElement, value: string) {
  await act(async () => {
    nativeValueSetter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function submit(scope: HTMLElement) {
  const form = scope.querySelector("form");
  if (!form) throw new Error("Expected a form");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

/** Opens the combobox behind `triggerId` and picks the option labelled `label`. */
async function pick(scope: HTMLElement, triggerId: string, label: string) {
  await act(async () => {
    (scope.querySelector(`#${triggerId}`) as HTMLButtonElement).click();
  });
  const option = [...scope.querySelectorAll<HTMLElement>("[cmdk-item]")].find(
    (node) => node.textContent?.trim() === label
  );
  if (!option) throw new Error(`Expected option ${label}`);
  await act(async () => {
    option.click();
  });
}

describe("PickupCreateMixDialog", () => {
  it("prevents submission when the name is blank and focuses the input", async () => {
    const { scope, onCreate } = await mount([]);
    const input = scope.querySelector('input[name="name"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    await typeInto(input, "   ");
    await submit(scope);

    expect(onCreate).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(scope.textContent).toContain("Enter a name for the mix.");
  });

  it("submits valid name and empty lineup by default, closing on success", async () => {
    const { scope, onCreate, onClose } = await mount([]);
    const input = scope.querySelector('input[name="name"]') as HTMLInputElement;

    await typeInto(input, "Friday Scrim");
    await submit(scope);

    expect(onCreate).toHaveBeenCalledWith("Friday Scrim", null, 1, "overwatch", null);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends the picked local time as an instant, and never one already past", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 2, 12, 0) });
    try {
      const { scope, onCreate } = await mount([]);
      const time = scope.querySelector("#pickup-start-time") as HTMLInputElement;

      await typeInto(time, "11:00");
      await submit(scope);
      expect(onCreate).not.toHaveBeenCalled();
      expect(document.activeElement?.id).toBe("pickup-start");
      expect(scope.textContent).toContain("This time has passed.");

      await typeInto(time, "19:00");
      await submit(scope);
      expect(onCreate).toHaveBeenCalledWith(
        expect.any(String),
        null,
        1,
        "overwatch",
        new Date("2027-01-02T19:00").toISOString()
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires choosing a source mix if 'From a previous mix' is selected", async () => {
    const game = sampleGame(12, "Old Scrim");
    const { scope, onCreate } = await mount([game]);

    const radios = scope.querySelectorAll('[role="radio"]');
    expect(radios.length).toBe(2);

    await act(async () => {
      radios[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await submit(scope);

    expect(onCreate).not.toHaveBeenCalled();
    expect(scope.textContent).toContain("Choose a previous mix.");
  });

  it("sends the time as typed when Enter submits it, and stops at one that is not a time", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 2, 9, 0) });
    try {
      const { scope, onCreate } = await mount([]);
      const time = scope.querySelector("#pickup-start-time") as HTMLInputElement;
      await typeInto(time, "12:00");

      await typeInto(time, "2575");
      await pressEnter(time);
      expect(onCreate).not.toHaveBeenCalled();
      expect(scope.querySelector('[role="alert"]')?.textContent).toContain("Enter a time as HH:MM");
      expect(document.activeElement?.id).toBe("pickup-start-time");
      expect(time.getAttribute("aria-invalid")).toBe("true");

      // Emptied, it is not the noon that still stands behind it either.
      await typeInto(time, "");
      await pressEnter(time);
      expect(onCreate).not.toHaveBeenCalled();

      await typeInto(time, "1930");
      await pressEnter(time);
      expect(onCreate.mock.calls.map((call) => call[4])).toEqual([new Date("2027-01-02T19:30").toISOString()]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not call a time passed because the text before it was not one", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 2, 9, 0) });
    try {
      const { scope, onCreate } = await mount([]);
      const time = scope.querySelector("#pickup-start-time") as HTMLInputElement;
      const leave = () =>
        act(async () => {
          time.focus();
          time.blur();
        });
      await typeInto(time, "12:00");
      await typeInto(time, "2575");
      await leave();
      await submit(scope);
      expect(onCreate).not.toHaveBeenCalled();
      expect(scope.textContent).toContain("Enter a time as HH:MM");

      // The same noon again: the picker has no change to report.
      await typeInto(time, "1200");
      await leave();
      expect(scope.textContent).not.toContain("This time has passed");
      expect(scope.textContent).not.toContain("Enter a time as HH:MM");
    } finally {
      vi.useRealTimers();
    }
  });

  it("repeats one mix: its lineup is not a choice, and the new one starts without a time", async () => {
    const game = { ...sampleGame(12, "Old Scrim"), starts_at: "2026-01-01T19:00:00Z" };
    const { scope, onCreate } = await mount([game], { repeat: game });

    expect(scope.querySelector("h2")?.textContent).toBe("Repeat the mix");
    expect(scope.querySelectorAll('[role="radio"]')).toHaveLength(0);
    expect(scope.querySelector("#pickup-clone-from")).toBeNull();
    expect((scope.querySelector("#pickup-start-time") as HTMLInputElement).value).toBe("");

    await submit(scope);
    expect(onCreate).toHaveBeenCalledWith(expect.any(String), 12, 1, "overwatch", null);
  });

  it("keeps entered data and displays error when submission fails", async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error("Network exploded"));
    const { scope, onClose } = await mount([], { onCreate });
    const input = scope.querySelector('input[name="name"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    await typeInto(input, "Kept Name");
    await submit(scope);

    expect(onCreate).toHaveBeenCalledWith("Kept Name", null, 1, "overwatch", null);
    expect(onClose).not.toHaveBeenCalled();
    const keptInput = scope.querySelector('input[name="name"]') as HTMLInputElement;
    expect(keptInput.value).toBe("Kept Name");
    expect(scope.textContent).toContain("Network exploded");
  });

  it("requires an explicit community in all mode and offers clones only from that community", async () => {
    const alpha = sampleGame(12, "Alpha mix");
    const beta = { ...sampleGame(13, "Beta mix"), workspace_id: 2 };
    const { scope, onCreate } = await mount([alpha, beta], { scopedWorkspaceId: null });
    await submit(scope);
    expect(onCreate).not.toHaveBeenCalled();
    const trigger = scope.querySelector("#pickup-workspace") as HTMLButtonElement;
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    await pick(scope, "pickup-workspace", "Beta");
    expect(trigger.getAttribute("aria-invalid")).toBeNull();
    await act(async () => {
      scope.querySelectorAll('[role="radio"]')[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      (scope.querySelector("#pickup-clone-from") as HTMLButtonElement).click();
    });
    expect(scope.textContent).toContain("Beta mix");
    expect(scope.textContent).not.toContain("Alpha mix");
    await pick(scope, "pickup-workspace", "Alpha");
    expect(scope.querySelector("#pickup-clone-from")).toBeNull();
    await submit(scope);
    expect(onCreate).toHaveBeenCalledWith(expect.any(String), null, 1, "overwatch", null);
  });

  it("names the directory's game and offers no other", async () => {
    const { scope, onCreate } = await mount([], { fixedDiscipline: "lol" });
    expect(scope.querySelector('#pickup-discipline[role="combobox"]')).toBeNull();
    expect(scope.querySelector("#pickup-discipline")?.textContent).toBe("League of Legends");
    await submit(scope);
    expect(onCreate).toHaveBeenCalledWith(expect.any(String), null, 1, "lol", null);
  });

  it("refuses a directory game the community has not enabled", async () => {
    const { scope, onCreate } = await mount([], { fixedDiscipline: "lol", scopedWorkspaceId: 2 });
    expect(scope.textContent).toContain("This community has not enabled this game.");
    await submit(scope);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("makes the host name the game under all games and copies only from a mix of that game", async () => {
    const owMix = sampleGame(12, "OW mix");
    const lolMix = { ...sampleGame(14, "LoL mix"), discipline: "lol" };
    const { scope, onCreate } = await mount([owMix, lolMix], { fixedDiscipline: null });
    const trigger = scope.querySelector("#pickup-discipline") as HTMLButtonElement;
    expect(trigger.textContent).toBe("Choose a game");
    await act(async () => {
      trigger.click();
    });
    expect([...scope.querySelectorAll("[cmdk-item]")].map((option) => option.textContent)).toEqual([
      "Overwatch",
      "League of Legends"
    ]);
    await act(async () => {
      trigger.click();
    });

    await submit(scope);
    expect(onCreate).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    expect(scope.textContent).toContain("Choose the game this mix is for.");

    await pick(scope, "pickup-discipline", "League of Legends");
    expect(trigger.textContent).toBe("League of Legends");
    await act(async () => {
      scope.querySelectorAll('[role="radio"]')[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      (scope.querySelector("#pickup-clone-from") as HTMLButtonElement).click();
    });
    expect(scope.textContent).toContain("LoL mix");
    expect(scope.textContent).not.toContain("OW mix");
  });
});
