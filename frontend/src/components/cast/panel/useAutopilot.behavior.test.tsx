// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import ru from "@/i18n/messages/ru.json";
import { castQueryKeys } from "@/lib/cast/query-keys";
import castService from "@/services/cast.service";

import { NextStep } from "./NextStep";
import type { Step } from "./steps";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/services/cast.service", () => ({ default: { update: vi.fn() } }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() } }));
// happy-dom has no workers.
vi.mock("@/lib/realtime/background-interval", async (original) => {
  const actual = await original<typeof import("@/lib/realtime/background-interval")>();
  return { ...actual, backgroundInterval: actual.pageInterval };
});

const START = Date.parse("2026-01-01T12:00:00Z");
/** The server's clock is an hour behind this computer's. */
const server = (ms: number) => new Date(START - 3_600_000 + ms).toISOString();
const { skip } = ru.cast.panel.autopilot;
const { match: SHOW_GAME, bans: SHOW_BANS } = ru.cast.panel.step.action;

const state = (patch: Partial<ReceivedCastState> = {}) =>
  ({
    workspace_id: 3,
    revision: 1,
    encounter_id: 9,
    scene: "bans",
    scene_at: server(-60_000),
    pause_until: null,
    marks: [],
    server_time: server(0),
    receivedAt: START,
    ...patch
  }) as ReceivedCastState;
/** A new object every time, as every render of the panel makes one. */
const showGame = (): Step => ({
  hint: [{ key: "playing", values: { map: 1 } }],
  action: { label: "match", update: { scene: "match", seen_encounter_id: 9 } }
});
const showBans = (): Step => ({
  hint: [{ key: "choosing.hero" }],
  action: { label: "bans", update: { scene: "bans", seen_encounter_id: 9 } }
});

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
let client: QueryClient;

const show = (step: Step, shown = state(), on = true) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="ru" timeZone="UTC" messages={ru}>
          <NextStep state={shown} onAirId={9} step={step} autopilot={{ on, turn: vi.fn() }} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.startsWith(name));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.mocked(castService.update).mockResolvedValue(state({ revision: 2, scene: "match" }));
  client = new QueryClient();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the autopilot", () => {
  it("presses the step once, five seconds after it appeared", async () => {
    await show(showGame());
    expect(button(SHOW_GAME)?.textContent).toBe(`${SHOW_GAME} через 5 с`);
    await pass(4_500);
    expect(button(SHOW_GAME)?.textContent).toBe(`${SHOW_GAME} через 1 с`);
    expect(castService.update).not.toHaveBeenCalled();
    await pass(500);
    expect(castService.update).toHaveBeenCalledWith(3, { scene: "match", seen_encounter_id: 9 });
    await pass(60_000);
    expect(castService.update).toHaveBeenCalledTimes(1);
  });

  it("does nothing while it is off", async () => {
    await show(showGame(), state(), false);
    await pass(60_000);
    expect(castService.update).not.toHaveBeenCalled();
    expect(button(skip)).toBeUndefined();
  });

  it("does not start over when the same step is read again, and does for another one", async () => {
    await show(showGame());
    await pass(3_000);
    await show(showGame(), state({ revision: 2, server_time: server(2_990), receivedAt: START + 3_000 }));
    await pass(2_000);
    expect(castService.update).toHaveBeenCalledTimes(1);

    await show(showBans(), state({ scene: "match" }));
    await pass(3_000);
    await show(showGame());
    await pass(4_500);
    expect(castService.update).toHaveBeenCalledTimes(1);
    await pass(500);
    expect(castService.update).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["result", 20],
    ["rosters", 12]
  ] as const)("leaves %s only after %i seconds on the server's clock", async (scene, seconds) => {
    await show(showGame(), state({ scene, scene_at: server(-2_000) }));
    expect(button(SHOW_GAME)?.textContent).toBe(`${SHOW_GAME} через ${seconds - 2} с`);
    await pass((seconds - 2) * 1000 - 250);
    expect(castService.update).not.toHaveBeenCalled();
    await pass(250);
    expect(castService.update).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["puts a match on air", { encounter_id: 9, seen_encounter_id: null, scene: "rosters" }],
    ["warns the teams", { next_encounter_id: 9 }],
    ["ends the match", { encounter_id: null, pause_minutes: 5, scene: "pause", seen_encounter_id: 9 }],
    ["asks for the scene already asked for", { scene: "bans", seen_encounter_id: 9 }]
  ] as const)("leaves to the caster a step that %s", async (_, update) => {
    await show({ hint: [], action: { label: "bans", update } });
    await pass(60_000);
    expect(castService.update).not.toHaveBeenCalled();
    expect(host.querySelector("button")?.textContent).toBe(SHOW_BANS);
  });

  it("leaves one step to the caster who says no, and keeps his place on the page", async () => {
    await show(showGame());
    button(skip)!.focus();
    await act(async () => button(skip)!.click());
    expect(button(skip)).toBeUndefined();
    expect(document.activeElement).toBe(button(SHOW_GAME));
    await show(showGame());
    await pass(60_000);
    expect(castService.update).not.toHaveBeenCalled();

    await show(showBans(), state({ scene: "match" }));
    await pass(5_000);
    expect(castService.update).toHaveBeenCalledTimes(1);
  });

  it("leaves the step to the caster who chose another scene meanwhile, here or in another panel", async () => {
    await show(showGame(), state({ scene_command: 1 }));
    await pass(3_000);
    await show(showGame(), state({ scene: "pause", scene_command: 2 }));
    expect(button(skip)).toBeUndefined();
    await pass(60_000);
    expect(castService.update).not.toHaveBeenCalled();

    // The next step is the autopilot's again.
    await show(showBans(), state({ scene: "pause", scene_command: 2 }));
    await pass(5_000);
    expect(castService.update).toHaveBeenCalledTimes(1);
  });

  it("does not press over a press that is still on its way", async () => {
    let answer = () => {};
    const press = client.getMutationCache().build(client, {
      mutationKey: castQueryKeys.update(3),
      mutationFn: () => new Promise<void>((resolve) => (answer = resolve))
    });
    await show(showGame(), state({ scene_command: 1 }));
    await pass(4_900);
    void press.execute(undefined);
    await pass(1_000);
    expect(castService.update).not.toHaveBeenCalled();
    answer();
    await show(showGame(), state({ scene: "pause", scene_command: 2 }));
    await pass(60_000);
    expect(castService.update).not.toHaveBeenCalled();
  });

  it("keeps the caster's place when the time runs out under his finger, and gives him none he did not have", async () => {
    await show(showGame());
    button(skip)!.focus();
    await pass(5_000);
    expect(document.activeElement).toBe(host.querySelector('[role="status"]'));

    (document.activeElement as HTMLElement).blur();
    await show(showBans(), state({ scene: "match" }));
    await pass(5_000);
    expect(castService.update).toHaveBeenCalledTimes(2);
    await show({ hint: [{ key: "onScreen" }], action: null });
    expect(document.activeElement).toBe(document.body);
  });

  it("does not repeat the caster's own press, nor one that failed", async () => {
    vi.mocked(castService.update).mockRejectedValue(new Error("offline"));
    await show(showGame());
    await pass(1_000);
    await act(async () => button(SHOW_GAME)!.click());
    await pass(60_000);
    expect(castService.update).toHaveBeenCalledTimes(1);

    await show(showBans(), state({ scene: "match" }));
    await pass(60_000);
    expect(castService.update).toHaveBeenCalledTimes(2);
    expect(button(SHOW_BANS)?.disabled).toBe(false);
  });

  it("counts without a word to a screen reader", async () => {
    await show(showGame());
    const line = host.querySelector('[role="status"]')!;
    const said = line.textContent;
    expect(said).toContain(ru.cast.panel.autopilot.soon);
    await pass(3_000);
    expect(line.textContent).toBe(said);
    expect(button(SHOW_GAME)?.querySelector("[aria-hidden]")?.textContent).toContain("через 2 с");
  });
});
