// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useCastState } from "@/hooks/cast/useCastState";
import ru from "@/i18n/messages/ru.json";
import castService from "@/services/cast.service";
import encounterService from "@/services/encounter.service";
import userService from "@/services/user.service";
import workspaceService from "@/services/workspace.service";
import type { CastBanner, CastState } from "@/types/cast.types";

import { Facts } from "./Facts";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/hooks/useRealtimeTopic", () => ({ useRealtimeTopic: vi.fn() }));
vi.mock("@/services/cast.service", () => ({ default: { getState: vi.fn(), update: vi.fn() } }));
vi.mock("@/services/encounter.service", () => ({ default: { getEncounter: vi.fn(), getAll: vi.fn() } }));
vi.mock("@/services/user.service", () => ({ default: { getDraftCard: vi.fn() } }));
vi.mock("@/services/workspace.service", () => ({ default: { getById: vi.fn() } }));

const SERVER = Date.parse("2026-01-01T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const MVP = "TeYzee: 4 раза MVP карты";
const mvpBanner = { title: MVP, detail: "За 2 турнира GNC", team_id: 71, character_id: null };

const seat = (slot: number, teamId: number, name: string, players: object[]) => ({
  id: slot,
  slot,
  team_id: teamId,
  name,
  score: 0,
  placement: null,
  team: { id: teamId, name, players }
});
const player = (id: number, name: string) => ({ id, user_id: id, display: { name }, is_newcomer: false });
const encounter = {
  id: 9,
  discipline: "overwatch",
  round: 1,
  status: "open",
  scoring_preset: "wins",
  stage_id: 5,
  teams: [seat(1, 71, "Red", [player(1, "TeYzee")]), seat(2, 72, "Blue", [player(2, "Rasetsu")])]
};
const base: CastState = {
  workspace_id: 3,
  revision: 1,
  tournament_id: 50,
  encounter_id: 9,
  next_encounter_id: null,
  scene: null,
  scene_command: 0,
  scene_at: null,
  pause_until: null,
  swapped: false,
  marks: [],
  lobby: null,
  next_lobby: null,
  wait_until: null,
  caster_hosts: false,
  banner: null,
  replay_command: 0,
  style_id: null,
  style_revision: null,
  server_time: iso(SERVER)
};
const plate = (over: Partial<CastBanner>): CastBanner => ({
  id: 1,
  title: "",
  detail: null,
  kills: null,
  seconds: null,
  team_id: null,
  character_id: null,
  until: iso(SERVER + 10_000),
  ...over
});

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

function Panel() {
  const { data } = useCastState(3);
  return data ? <Facts state={data} /> : null;
}
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

async function render(over: Partial<CastState> = {}) {
  vi.mocked(castService.getState).mockResolvedValue({ ...base, ...over });
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="ru" timeZone="UTC" messages={ru}>
          <Panel />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await pass(100);
}

const labelled = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const ownButton = () => host.querySelector<HTMLButtonElement>("form button")!;
const status = () => host.querySelector('[role="status"]')?.textContent;
const type = (text: string) =>
  act(async () => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  vi.useFakeTimers();
  // This computer's clock is seven minutes ahead of the server's.
  vi.setSystemTime(SERVER + 7 * 60_000);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.mocked(encounterService.getEncounter).mockResolvedValue(encounter as never);
  vi.mocked(encounterService.getAll).mockResolvedValue({ results: [encounter] } as never);
  vi.mocked(workspaceService.getById).mockResolvedValue({ id: 3, name: "GNC" } as never);
  vi.mocked(userService.getDraftCard).mockImplementation(async (id) => {
    if (id === 2) throw new Error("no card");
    return { tournaments: 2, tournaments_won: 0, mvp_maps: 4, characters: [] } as never;
  });
  let revision = 1;
  vi.mocked(castService.update).mockImplementation(async (_id, { banner }) => {
    revision += 1;
    const server = Date.now() - 7 * 60_000;
    return {
      ...base,
      revision,
      server_time: iso(server),
      banner: banner ? plate({ detail: null, ...banner, id: revision, until: iso(server + 10_000) }) : null
    };
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("puts a fact on the screen and takes it off with the same button, which keeps the focus", async () => {
  await render();
  const button = labelled(`В эфир: ${MVP}`)!;
  button.focus();
  await act(async () => button.click());
  await pass(0);
  expect(castService.update).toHaveBeenLastCalledWith(3, { banner: mvpBanner });
  expect(status()).toBe(`На экране: ${MVP}`);
  expect(labelled(`Убрать: ${MVP}`)).toBe(button);
  expect(document.activeElement).toBe(button);

  await act(async () => button.click());
  await pass(0);
  expect(castService.update).toHaveBeenLastCalledWith(3, { banner: null });
  expect(button.textContent).toBe("В эфир");
  expect(status()).toBe("");
});

it("does not send twice, nor lose the focus, while the first press is on its way", async () => {
  vi.mocked(castService.update).mockReturnValue(new Promise(() => {}));
  await render();
  const button = labelled(`В эфир: ${MVP}`)!;
  button.focus();
  await act(async () => button.click());
  await pass(0);
  await act(async () => button.click());
  expect(castService.update).toHaveBeenCalledTimes(1);
  expect(button.disabled).toBe(false);
  expect(document.activeElement).toBe(button);
});

it("lets the plate go after its ten seconds by a clock that is minutes off", async () => {
  await render({ banner: plate(mvpBanner) });
  await pass(8_000);
  expect(labelled(`Убрать: ${MVP}`)).not.toBeNull();
  await pass(3_000);
  expect(labelled(`Убрать: ${MVP}`)).toBeNull();
  expect(labelled(`В эфир: ${MVP}`)).not.toBeNull();
});

it("takes off a kill streak the log has put there", async () => {
  await render({ banner: plate({ title: "Rasetsu", kills: 4, seconds: 6 }) });
  await act(async () => labelled("Убрать: Rasetsu, 4 убийства подряд")?.click());
  expect(castService.update).toHaveBeenLastCalledWith(3, { banner: null });
});

it("sends the caster's own words and leaves them in the field", async () => {
  await render();
  expect(ownButton().disabled).toBe(true);
  await type("  Пауза, пять минут ");
  await act(async () => host.querySelector("form")!.requestSubmit());
  await pass(0);
  expect(castService.update).toHaveBeenLastCalledWith(3, { banner: { title: "Пауза, пять минут" } });
  expect(host.querySelector("input")!.value).toBe("  Пауза, пять минут ");
  expect(ownButton().textContent).toBe("Убрать");

  // Enter once more shows them again; only the button takes them off.
  await act(async () => host.querySelector("form")!.requestSubmit());
  await pass(0);
  expect(castService.update).toHaveBeenLastCalledWith(3, { banner: { title: "Пауза, пять минут" } });
  await act(async () => ownButton().click());
  await pass(0);
  expect(castService.update).toHaveBeenLastCalledWith(3, { banner: null });
});

it("gives no team to a fact about the next match: its teams are not on air", async () => {
  await render({ encounter_id: null, next_encounter_id: 9 });
  await act(async () => labelled(`В эфир: ${MVP}`)?.click());
  expect(castService.update).toHaveBeenLastCalledWith(3, { banner: { ...mvpBanner, team_id: null } });
});

it("offers the own text alone while there is no match, or its reads fail", async () => {
  await render({ encounter_id: null });
  expect(encounterService.getEncounter).not.toHaveBeenCalled();
  expect(host.querySelector("ul")).toBeNull();
  expect(host.querySelector("input")).not.toBeNull();

  vi.mocked(encounterService.getEncounter).mockRejectedValue(new Error("down"));
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  await pass(120_000);
  expect(encounterService.getEncounter).toHaveBeenCalledTimes(2);
  expect(host.querySelector("ul")).toBeNull();
  expect(host.querySelector("input")).not.toBeNull();
});
