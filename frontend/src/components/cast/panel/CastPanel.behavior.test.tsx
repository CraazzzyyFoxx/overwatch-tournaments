// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ru from "@/i18n/messages/ru.json";
import { CAST_SCENE_KEYS } from "@/lib/cast/scenes";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import { WordedError } from "@/lib/worded-error";
import adminService from "@/services/admin.service";
import castService from "@/services/cast.service";
import encounterService from "@/services/encounter.service";
import tournamentService from "@/services/tournament.service";
import workspaceService from "@/services/workspace.service";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import { useAuthProfileStore, type AuthProfile } from "@/stores/auth-profile.store";
import type { CastControl, CastObs, CastState } from "@/types/cast.types";

import { CastPanel } from "./CastPanel";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { topics, onAirData } = vi.hoisted(() => ({
  topics: new Map<string, (event: { event_type: string; data: unknown }) => void>(),
  onAirData: { match: null as object | null }
}));
vi.mock("@/hooks/useRealtimeTopic", () => ({
  useRealtimeTopic: (topic: string | null, onEvent: (event: { event_type: string; data: unknown }) => void) => {
    if (topic) topics.set(topic, onEvent);
  }
}));
vi.mock("@/hooks/cast/useCastData", async (original) => ({
  ...(await original<typeof import("@/hooks/cast/useCastData")>()),
  useCastData: () => ({ data: { workspace: { color: null }, match: onAirData.match } })
}));
vi.mock("@/services/encounter.service", () => ({ default: { getAll: vi.fn(), getEncounter: vi.fn() } }));
vi.mock("@/services/admin.service", () => ({ default: { getPregameRooms: vi.fn() } }));
vi.mock("@/services/cast.service", () => ({
  default: { getState: vi.fn(), getControl: vi.fn(), getCurrentStyle: vi.fn(), setTournamentStyle: vi.fn(), update: vi.fn() }
}));
// It plays a whole broadcast: the panel's own business is which theme it plays.
vi.mock("@/components/cast/live/Example", () => ({
  ThemeExample: ({ theme }: { theme: string }) => <output data-playing={theme} />
}));
vi.mock("@/services/workspace.service", () => ({
  default: { getById: vi.fn().mockResolvedValue({ id: 3, disciplines_enabled: ["overwatch"] }) }
}));
vi.mock("@/services/tournament.service", () => ({
  default: { getAll: vi.fn().mockResolvedValue({ results: [] }), getPublicOverview: vi.fn().mockResolvedValue({}) }
}));
// happy-dom has no workers.
vi.mock("@/lib/realtime/background-interval", async (original) => {
  const actual = await original<typeof import("@/lib/realtime/background-interval")>();
  return { ...actual, backgroundInterval: actual.pageInterval };
});
const { makeStinger } = vi.hoisted(() => ({ makeStinger: vi.fn() }));
// Only a real browser can encode a video.
vi.mock("@/lib/cast/stinger", async (original) => ({
  ...(await original<typeof import("@/lib/cast/stinger")>()),
  makeStinger
}));
const { notify } = vi.hoisted(() => ({
  notify: { success: vi.fn(), info: vi.fn(), error: vi.fn(), apiError: vi.fn() }
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify }));

const community = { id: 3, slug: "gnc", name: "GNC", iconUrl: null, color: "#18597c" };
const state: CastState = {
  workspace_id: 3,
  revision: 1,
  tournament_id: null,
  encounter_id: null,
  next_encounter_id: null,
  scene: "bans",
  scene_command: 1,
  scene_at: null,
  pause_until: null,
  swapped: false,
  marks: [],
  lobby: null,
  next_lobby: null,
  wait_until: null,
  caster_hosts: false,
  banner: null,
  casters: [],
  replay_command: 0,
  theme: null,
  style_id: null,
  style_revision: null,
  server_time: "2026-01-01T00:00:00Z"
};
const obs: CastObs = {
  scene: "match",
  scenes: [...CAST_SCENE_KEYS],
  streaming: true,
  replay: false,
  level: 4,
  live: false,
  seen_at: "2026-01-01T00:00:00Z"
};
const caster: AuthProfile = {
  username: "caster",
  roles: [],
  permissions: [],
  denies: [],
  isSuperuser: false,
  workspaces: [{ workspace_id: 3, slug: "gnc", roles: ["caster"], permissions: ["cast.control"] }],
  linkedPlayers: []
};

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
let client: QueryClient;

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));

async function render(control: Partial<CastControl> = {}) {
  vi.mocked(castService.getState).mockResolvedValue(control.state ?? state);
  vi.mocked(castService.getControl).mockResolvedValue({
    state,
    obs,
    invite_tag: null,
    aired: [],
    players: [],
    crew: [],
    ...control
  });
  await mount();
}

async function mount() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="ru" timeZone="UTC" messages={ru}>
          <CastPanel community={community} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await settle();
}

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === name);

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  useAuthProfileStore.setState({ status: "authenticated", user: caster });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("who may open the panel", () => {
  it("sends a guest to sign in and back to this page", async () => {
    window.history.replaceState(null, "", "/cast/gnc");
    useAuthProfileStore.setState({ status: "anonymous", user: undefined });
    await render();
    expect(castService.getControl).not.toHaveBeenCalled();
    await act(async () => button("Войти")?.click());
    expect(useAuthModalStore.getState()).toMatchObject({ isOpen: true, nextPath: "/cast/gnc" });
  });

  it("tells a member of another community's cast who grants the role", async () => {
    useAuthProfileStore.setState({
      user: { ...caster, workspaces: [{ ...caster.workspaces[0], workspace_id: 4 }] }
    });
    await render();
    expect(host.textContent).toContain("роль «Кастер»");
    expect(castService.getControl).not.toHaveBeenCalled();
  });

  it("offers another try when the profile did not load", async () => {
    const fetchMe = vi.fn();
    useAuthProfileStore.setState({ status: "error", user: undefined, fetchMe });
    await render();
    await act(async () => button("Повторить")?.click());
    expect(fetchMe).toHaveBeenCalledWith({ force: true });
  });
});

describe("scene buttons", () => {
  it("press the scene OBS shows, not the one asked for last", async () => {
    await render();
    expect(button("Матч")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Карты и баны")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("press the scene an OBS that lets us read but not switch shows", async () => {
    await render({ obs: { ...obs, level: 2 } });
    expect(button("Матч")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Матч")?.disabled).toBe(true);
    expect(button("Карты и баны")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("start the break with its length", async () => {
    vi.mocked(castService.update).mockResolvedValue({ ...state, revision: 2 });
    await render();
    await act(async () => button("Пауза")?.click());
    expect(castService.update).toHaveBeenCalledWith(3, { scene: "pause", pause_minutes: 5 });
  });

  it.each([
    ["OBS is away", null, "Матч", "Запустите OBS"],
    ["OBS keeps its scenes closed", { ...obs, level: 1, scenes: [] }, "Матч", "Продвинутый доступ к OBS"],
    ["the scene was not imported", { ...obs, scenes: obs.scenes.slice(1) }, "Матч", "сцены: Матч"]
  ])("are off with the reason when %s", async (_case, report, name, reason) => {
    await render({ obs: report });
    const scene = button(name);
    expect(scene?.disabled).toBe(true);
    expect(document.getElementById(scene?.getAttribute("aria-describedby") ?? "")?.textContent).toContain(reason);
  });
});

it.each([
  ["OBS is away", null],
  ["OBS keeps its scenes closed", { ...obs, level: 1, scenes: [] }],
  ["the pause scene was not imported", { ...obs, scenes: obs.scenes.slice(0, 4) }]
])("starts the break's timer alone when %s", async (_case, report) => {
  vi.mocked(castService.update).mockResolvedValue({ ...state, revision: 2 });
  await render({ obs: report });
  expect(button("Пауза")).toBeUndefined();
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Длина паузы"]')?.disabled).toBe(false);
  await act(async () => button("Запустить таймер")?.click());
  expect(castService.update).toHaveBeenCalledWith(3, { pause_minutes: 5 });
});

describe("with the layer in OBS", () => {
  const layer = { ...obs, scene: null, scenes: [], level: 1, live: true };
  beforeEach(() => void vi.mocked(castService.update).mockResolvedValue({ ...state, revision: 2 }));

  it("every scene can be pressed, and the one on can be taken off", async () => {
    await render({ obs: layer });
    expect(button("Карты и баны")?.getAttribute("aria-pressed")).toBe("true");
    for (const scene of ["Матч", "Кастеры", "Команды", "Скоро начнём"]) expect(button(scene)?.disabled).toBe(false);
    await act(async () => button(ru.cast.panel.scene.clear)?.click());
    expect(castService.update).toHaveBeenCalledWith(3, { scene: null });
  });

  it("there is nothing to take off where OBS keeps the scenes itself, or nothing is on", async () => {
    await render();
    expect(button(ru.cast.panel.scene.clear)).toBeUndefined();
    await render({ obs: layer, state: { ...state, scene: null } });
    expect(button(ru.cast.panel.scene.clear)).toBeUndefined();
  });

  it("tells how to let it save a replay", async () => {
    await render({ obs: layer, state: { ...state, tournament_id: 50, encounter_id: 7 } });
    expect(host.textContent).toContain(ru.cast.panel.moment.noAccess);
  });
});

describe("the countdown to the start", () => {
  const planned = (hours: number) => {
    const scheduled_at = new Date(Date.now() + hours * 3_600_000).toISOString();
    vi.mocked(encounterService.getAll).mockResolvedValue({
      results: [{ id: 1, slot_count: 2, scoring_preset: "wins", round: 1, status: "open", teams: [], scheduled_at }]
    } as never);
    return scheduled_at;
  };
  beforeEach(() => void vi.mocked(castService.update).mockResolvedValue({ ...state, revision: 2 }));

  it("runs to the first match of the day", async () => {
    const pause_until = planned(2);
    await render({ state: { ...state, tournament_id: 50 } });
    await act(async () => button("Скоро начнём")?.click());
    expect(castService.update).toHaveBeenCalledWith(3, { scene: "soon", pause_until });
  });

  it.each([
    ["the first match is late already", -1],
    ["it is days away", 40]
  ])("runs for the chosen minutes when %s", async (_case, hours) => {
    planned(hours);
    await render({ state: { ...state, tournament_id: 50 } });
    await act(async () => button("Скоро начнём")?.click());
    expect(castService.update).toHaveBeenCalledWith(3, { scene: "soon", pause_minutes: 5 });
  });
});

describe("who casts", () => {
  const t = ru.cast.panel.casters;
  const rowan = { user_id: 1, name: "Rowan", avatar_url: "/rowan.png" };
  const sage = { user_id: 2, name: "Sage", avatar_url: null };
  const open = async (casters: CastState["casters"]) => {
    vi.mocked(castService.update).mockResolvedValue({ ...state, revision: 2 });
    await render({ state: { ...state, casters }, crew: [rowan, sage] });
    await act(async () =>
      [...host.querySelectorAll("button")].find(({ textContent }) => textContent?.startsWith(t.title))?.click()
    );
  };
  const named = ({ name, avatar_url }: typeof rowan | typeof sage) => ({ name, avatar_url });

  it("sends everybody on the list: accounts by id, guests by name", async () => {
    await open([named(rowan), { name: "Guest", avatar_url: null }]);
    await act(async () => host.querySelector<HTMLElement>('[aria-label="Убрать: Guest"]')?.click());
    expect(castService.update).toHaveBeenCalledWith(3, { casters: [{ user_id: 1 }] });
  });

  it("adds a guest to those already there", async () => {
    await open([named(rowan)]);
    const label = [...host.querySelectorAll("label")].find(({ textContent }) => textContent === t.guest)!;
    const field = document.getElementById(label.htmlFor) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, " Juno ");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => field.form!.requestSubmit());
    await settle();
    expect(castService.update).toHaveBeenCalledWith(3, { casters: [{ user_id: 1 }, { name: "Juno" }] });
    expect(field.value).toBe("");
  });

  it("takes no more than the scene has room for", async () => {
    await open([named(rowan), named(sage), { name: "A", avatar_url: null }, { name: "B", avatar_url: null }]);
    expect(host.textContent).toContain(t.full);
    expect(button(t.addGuest)).toBeUndefined();
  });
});

describe("the look of the broadcast", () => {
  const t = ru.cast.panel.setup.look;
  const mayStyle = { ...caster, workspaces: [{ ...caster.workspaces[0], permissions: ["cast.control", "cast.style"] }] };
  const openSetup = async (own: Partial<CastState>) => {
    await render({ state: { ...state, tournament_id: 50, ...own } });
    await act(async () => button("Настройка OBS")?.click());
    await settle();
  };
  const playing = () => host.querySelector<HTMLElement>("[data-playing]")?.dataset.playing;

  it("shows a theme before it is put on", async () => {
    useAuthProfileStore.setState({ user: mayStyle });
    vi.mocked(castService.setTournamentStyle).mockResolvedValue({} as never);
    await openSetup({ theme: "sunset" });
    expect(playing()).toBe("sunset");
    expect(button("«Закат» включена")?.disabled).toBe(true);
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find((o) => o.textContent === "Арена")?.click());
    expect(playing()).toBe("arena");
    expect(castService.setTournamentStyle).not.toHaveBeenCalled();
    await act(async () => button("Включить «Арена»")?.click());
    expect(castService.setTournamentStyle).toHaveBeenCalledExactlyOnceWith(3, 50, { choice: "theme", theme: "arena" });
  });

  it.each([
    ["by a caster who may not change it", caster, 50, t.forbidden],
    ["without a tournament", mayStyle, null, t.noTournament]
  ])("is only looked at %s", async (_case, user, tournament_id, reason) => {
    useAuthProfileStore.setState({ user });
    await openSetup({ tournament_id });
    expect(playing()).toBe("sunset");
    expect(host.textContent).toContain(reason);
    expect(host.textContent).not.toContain("Включить «");
  });
});

it("asks to prepare a game only where the community plays it", async () => {
  const { title } = ru.cast.panel.setup.game;
  await render();
  await act(async () => button("Настройка OBS")?.click());
  await vi.waitFor(async () => {
    await settle();
    expect(host.textContent).toContain(title);
  });

  vi.mocked(workspaceService.getById).mockResolvedValueOnce({ id: 3, disciplines_enabled: ["lol", "chess"] } as never);
  await act(async () => client.refetchQueries());
  await settle();
  expect(host.textContent).not.toContain(title);
});

it("gives the layer's address to drag into OBS, and says when it is there", async () => {
  const t = ru.cast.panel.setup.layer;
  await render();
  await act(async () => button("Настройка OBS")?.click());
  const link = [...host.querySelectorAll("a")].find((candidate) => candidate.textContent === t.drag)!;
  expect(link.getAttribute("href")).toBe(`${window.location.origin}/cast/3/live?layer-name=Kacheli`);
  expect(host.textContent).toContain(t.waiting);
  await act(async () =>
    topics.get("workspace:3:cast")?.({
      event_type: "cast.obs",
      data: { ...obs, live: true, seen_at: "2026-01-01T00:01:00Z" }
    })
  );
  await settle();
  expect(host.textContent).toContain(t.on);
});

it("explains a refusal in words the caster can act on", async () => {
  const { ApiError } = await import("@/lib/api/error");
  vi.mocked(castService.update).mockRejectedValue(
    new ApiError(409, [{ code: "cast_match_not_ready", msg: "Encounter teams are not resolved" }])
  );
  await render();
  await act(async () => button("Сетка")?.click());
  expect(notify.apiError).toHaveBeenCalledWith(new WordedError(ru.cast.panel.errors.cast_match_not_ready), {
    title: ru.cast.panel.errors.failed
  });
});

describe("an OBS report from a read", () => {
  const answerLate = async (late: CastObs | null) => {
    let answer: (control: CastControl) => void = () => {};
    vi.mocked(castService.getState).mockResolvedValue(state);
    vi.mocked(castService.getControl).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await mount();
    await act(async () =>
      topics.get("workspace:3:cast")?.({
        event_type: "cast.obs",
        data: { ...obs, scene: "bracket", seen_at: "2026-01-01T00:01:00Z" }
      })
    );
    await act(async () => answer({ state, obs: late, invite_tag: null, aired: [], players: [], crew: [] }));
    await settle();
  };

  it.each([
    ["says OBS was away", null],
    ["is older", obs]
  ])("does not undo an event that came meanwhile when it %s", async (_case, late) => {
    await answerLate(late);
    expect(host.textContent).toContain("OBS на связи");
    expect(button("Сетка")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("is believed when it was asked for after the last event", async () => {
    await answerLate(null);
    vi.mocked(castService.getControl).mockResolvedValue({
      state,
      obs: null,
      invite_tag: null,
      aired: [],
      players: [],
      crew: []
    });
    await act(async () => client.refetchQueries());
    await settle();
    expect(host.textContent).toContain("OBS не на связи");
  });
});

it("lists the public matches to a caster who may not see the rooms", async () => {
  const seat = (slot: number, name: string) => ({ id: slot, slot, team_id: slot, name, score: 0 });
  const duel = {
    id: 1,
    slot_count: 2,
    scoring_preset: "wins",
    round: 1,
    status: "open",
    teams: [seat(1, "Red"), seat(2, "Blue")]
  };
  vi.mocked(encounterService.getAll).mockResolvedValue({ results: [duel] } as never);
  await render({ state: { ...state, tournament_id: 50 } });
  expect(host.textContent).toContain("Red и Blue");
  expect(adminService.getPregameRooms).not.toHaveBeenCalled();
});

describe("the match on offer", () => {
  const seat = (slot: number, team_id: number, name: string) => ({ id: slot, slot, team_id, name, score: 0 });
  const duel = (id: number, round: number, one: string, two: string) => ({
    id,
    slot_count: 2,
    scoring_preset: "wins",
    round,
    status: "open",
    teams: [seat(1, id * 10, one), seat(2, id * 10 + 1, two)]
  });
  const chosen = { ...state, tournament_id: 50 };
  const STEP = ru.cast.panel.step;
  beforeEach(() => {
    onAirData.match = null;
    vi.mocked(encounterService.getAll).mockResolvedValue({
      results: [duel(1, 1, "Red", "Blue"), duel(2, 2, "Green", "Pink")]
    } as never);
    vi.mocked(castService.update).mockResolvedValue({ ...chosen, revision: 2, next_encounter_id: 1 });
  });

  it("warns its teams with one press, and can still go on air before they are ready", async () => {
    await render({ state: chosen });
    await act(async () => button(STEP.action.warn)?.click());
    await settle();
    expect(castService.update).toHaveBeenCalledTimes(1);
    expect(castService.update).toHaveBeenCalledWith(3, { next_encounter_id: 1 });
    expect(button(STEP.action.warn)).toBeUndefined();
    await act(async () => button(ru.cast.panel.next.onAir)?.click());
    expect(castService.update).toHaveBeenLastCalledWith(3, { encounter_id: 1, seen_encounter_id: null });
  });

  it("is not one that was on air, and gives way to another from the list", async () => {
    await render({ state: chosen, aired: [1] });
    expect(host.textContent).toContain("Green и Pink");
    expect(host.textContent).not.toContain("Red и Blue");
    await act(async () => button(STEP.other)?.click());
    await act(async () => [...host.querySelectorAll("button")].find((row) => row.textContent?.includes("Red и Blue"))?.click());
    expect(castService.update).toHaveBeenLastCalledWith(3, { next_encounter_id: 1 });
  });
});

it("has the draft's scene only for a tournament that drafts its teams", async () => {
  const flow = (mode: string) => ({ flow_nodes: [{ id: 1, kind: "formation", config: { mode } }] }) as never;
  vi.mocked(encounterService.getAll).mockResolvedValue({ results: [] } as never);
  vi.mocked(tournamentService.getPublicOverview).mockResolvedValueOnce(flow("balancer"));
  await render({ state: { ...state, tournament_id: 50 } });
  expect(button("Драфт")).toBeUndefined();
  vi.mocked(tournamentService.getPublicOverview).mockResolvedValueOnce(flow("draft"));
  await act(async () => client.refetchQueries());
  await settle();
  expect(button("Драфт")).toBeDefined();
});

describe("the match on air", () => {
  const onAir = { ...state, tournament_id: 50, encounter_id: 9 };
  beforeEach(() => {
    const team = (teamId: number, name: string) => ({ id: teamId * 10, teamId, name, captainHeroColor: null });
    onAirData.match = {
      encounterId: 9,
      round: "Раунд 1",
      bestOf: 2,
      teams: { a: team(71, "Red"), b: team(72, "Blue") },
      score: { a: 1, b: 0 },
      turn: null,
      games: [
        { position: 1, state: "done", marked: true, winner: "a", bans: { a: [], b: [] } },
        { position: 2, state: "current", marked: false, winner: null, bans: { a: [], b: [] } }
      ]
    };
    vi.mocked(encounterService.getAll).mockResolvedValue({ results: [] } as never);
  });

  it("tells an even series in maps", async () => {
    await render({ state: onAir });
    expect(host.textContent).toContain("Раунд 1, 2 карты, карта 2");
  });

  it("names the match in every mark, and reads the state again when another one is on air", async () => {
    const { ApiError } = await import("@/lib/api/error");
    vi.mocked(castService.update).mockRejectedValue(
      new ApiError(409, [{ code: "cast_match_changed", msg: "Another match is on air now" }])
    );
    await render({ state: onAir });
    const reads = vi.mocked(castService.getState).mock.calls.length;
    await act(async () => button("+1 карта")?.click());
    expect(castService.update).toHaveBeenLastCalledWith(3, { mark: { encounter_id: 9, position: 2, team_id: 71 } });
    await act(async () => button("Отменить")?.click());
    expect(castService.update).toHaveBeenLastCalledWith(3, { mark: { encounter_id: 9, position: 1, team_id: null } });
    expect(notify.apiError).toHaveBeenCalledWith(new WordedError(ru.cast.panel.errors.cast_match_changed), {
      title: ru.cast.panel.errors.failed
    });
    expect(vi.mocked(castService.getState).mock.calls.length).toBeGreaterThan(reads);
  });

  it("offers the results of the map just marked with one press", async () => {
    vi.mocked(castService.update).mockResolvedValue({ ...onAir, revision: 2 });
    await render({ state: onAir });
    await act(async () => button(ru.cast.panel.step.action.mapResult)?.click());
    expect(castService.update).toHaveBeenCalledTimes(1);
    expect(castService.update).toHaveBeenCalledWith(3, { scene: "result", seen_encounter_id: 9 });
  });

  it("keeps the autopilot off until the caster turns it on, and remembers that for this community", async () => {
    const isOn = () => host.querySelector('[role="switch"]')?.getAttribute("aria-checked");
    await render({ state: onAir });
    expect(isOn()).toBe("false");
    await act(async () => host.querySelector<HTMLElement>('[role="switch"]')?.click());
    expect(isOn()).toBe("true");
    expect(button(ru.cast.panel.autopilot.skip)).toBeDefined();

    await act(async () => root.unmount());
    root = createRoot(host);
    await mount();
    expect(isOn()).toBe("true");

    await act(async () => root.unmount());
    root = createRoot(host);
    localStorage.setItem("owt-cast-autopilot:4", "true");
    localStorage.removeItem("owt-cast-autopilot:3");
    await mount();
    expect(isOn()).toBe("false");
    localStorage.clear();
  });

  it("offers the results of a map once, and again when its mark was a mistake", async () => {
    const report = async (scene: CastObs["scene"], second: number) => {
      await act(async () =>
        topics.get("workspace:3:cast")?.({
          event_type: "cast.obs",
          data: { ...obs, scene, seen_at: `2026-01-01T00:01:0${second}Z` }
        })
      );
      await settle();
    };
    const { mapResult, match: game } = ru.cast.panel.step.action;
    await render({ state: onAir });
    expect(button(mapResult)).toBeDefined();
    await report("result", 1);
    await report("pause", 2);
    expect(button(mapResult)).toBeUndefined();
    expect(button(game)).toBeDefined();

    const marked = onAirData.match as { games: object[] };
    onAirData.match = { ...marked, games: [{ ...marked.games[1], position: 1 }] };
    await report("match", 3);
    onAirData.match = marked;
    await report("pause", 4);
    expect(button(mapResult)).toBeDefined();
  });

  it("remembers a moment, and warns when OBS will not save it", async () => {
    vi.mocked(castService.update).mockResolvedValue({ ...onAir, revision: 2 });
    await render({ state: onAir });
    const { action, saved, noReplay } = ru.cast.panel.moment;
    expect(host.textContent).toContain(noReplay);
    await act(async () => button(action)?.click());
    await settle();
    expect(castService.update).toHaveBeenCalledWith(3, { moment: { encounter_id: 9 } });
    expect(notify.success).toHaveBeenCalledWith(saved);
  });

  describe("and the teams in the lobby", () => {
    const LOBBY = ru.cast.panel.lobby;
    const fresh = () => {
      const match = onAirData.match as { games: { state: string }[] };
      onAirData.match = { ...match, games: [{ ...match.games[1], position: 1 }] };
    };
    const waiting = { ...onAir, wait_until: "2026-01-01T00:07:30Z" };
    const saveTag = async (tag: string) => {
      const input = host.querySelector("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, tag);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => button(LOBBY.save)?.click());
      await settle();
    };

    it("answers them with one press, and takes it back", async () => {
      fresh();
      let revision = 1;
      vi.mocked(castService.update).mockImplementation(async (_id, update) => ({
        ...waiting,
        revision: (revision += 1),
        lobby: update.lobby?.state ?? null
      }));
      await render({ state: waiting, invite_tag: "Caster#2130" });
      expect(host.textContent).toContain(LOBBY.title);
      expect(host.textContent).toContain("Через 7:30 начнут без вас");
      expect(host.textContent).toContain("Команды пригласят Caster#2130");

      await act(async () => button(LOBBY.join)?.click());
      expect(castService.update).toHaveBeenLastCalledWith(3, { lobby: { encounter_id: 9, state: "joined" } });
      await settle();
      expect(host.textContent).toContain(LOBBY.joined);
      await act(async () => button(LOBBY.undo)?.click());
      expect(castService.update).toHaveBeenLastCalledWith(3, { lobby: { encounter_id: 9, state: null } });
      await settle();
      expect(host.textContent).toContain(LOBBY.title);
    });

    it("lists nobody to invite until it knows whose match it is", async () => {
      fresh();
      const player = (team_id: number, name: string) => ({ team_id, name, battletag: `${name}#1` });
      const seats = (...ids: number[]) => ({ teams: ids.map((id) => ({ id, slot: id, team_id: id, name: `T${id}` })) }) as never;
      let arrive: (encounter: never) => void = () => {};
      vi.mocked(encounterService.getEncounter).mockReturnValue(new Promise((resolve) => (arrive = resolve)));
      // Team 60 is of the match before; its list is still here while the new one is on its way.
      await render({ state: { ...waiting, caster_hosts: true }, players: [player(60, "Before"), player(71, "Now")] });
      expect(host.textContent).not.toContain("Before#1");
      await act(async () => arrive(seats(71, 72)));
      await settle();
      expect(host.textContent).toContain("Now#1");
      expect(host.textContent).not.toContain("Before#1");
    });

    it("lets him say whom they should invite", async () => {
      fresh();
      vi.mocked(castService.update).mockResolvedValue({ ...waiting, revision: 2 });
      await render({ state: waiting });
      expect(host.textContent).toContain(LOBBY.noTag);
      await act(async () => button(LOBBY.add)?.click());
      await saveTag(" Observer#77 ");
      expect(castService.update).toHaveBeenLastCalledWith(3, { invite_tag: "Observer#77" });
      expect(host.textContent).toContain("Команды пригласят Observer#77");
    });

    it("keeps the tag he typed when an older read arrives late", async () => {
      fresh();
      let arrive: (control: never) => void = () => {};
      await render({ state: waiting, invite_tag: "Old#1" });
      vi.mocked(castService.getControl).mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
      void client.refetchQueries({ queryKey: ["cast", 3, "obs"] });
      vi.mocked(castService.update).mockResolvedValue({ ...waiting, revision: 2 });
      await act(async () => button(LOBBY.change)?.click());
      await saveTag("New#2");
      await act(async () => arrive({ state: waiting, obs: null, invite_tag: "Old#1" } as never));
      await settle();
      expect(host.textContent).toContain("Команды пригласят New#2");
    });

    // The match may be picked in the middle of its series: its teams still have to invite him.
    it("asks after a map too", async () => {
      await render({ state: waiting });
      expect(host.textContent).toContain(LOBBY.title);
    });

    it("leaves a started series alone once the time is out", async () => {
      await render({ state: { ...waiting, wait_until: "2025-12-31T23:59:00Z" } });
      expect(host.textContent).not.toContain(LOBBY.title);
      expect(host.textContent).not.toContain(LOBBY.released);
    });
  });
});

describe("the keyboard's place when the match on air changes", () => {
  const seat = (slot: number, name: string) => ({ id: slot, slot, team_id: slot, name, score: 0 });
  const duel = { id: 1, slot_count: 2, scoring_preset: "wins", round: 1, status: "open", teams: [seat(1, "Red"), seat(2, "Blue")] };
  const STEP = ru.cast.panel.step;
  const END = ru.cast.panel.onAir.end;
  const off = { ...state, tournament_id: 50, next_encounter_id: 1 };
  const on = { ...state, tournament_id: 50, encounter_id: 1 };
  const side = (id: number, name: string) => ({ id, teamId: id, name, captainHeroColor: null });
  const none = { a: [], b: [] };
  const air = {
    encounterId: 1,
    round: "Раунд 1",
    bestOf: 3,
    teams: { a: side(1, "Red"), b: side(2, "Blue") },
    score: { a: 0, b: 0 },
    turn: { kind: "hero" },
    games: [{ position: 1, state: "current", marked: false, winner: null, bans: none }]
  };
  const press = async (name: string) => {
    button(name)?.focus();
    await act(async () => button(name)?.click());
    await settle();
  };
  const announce = async (next: CastState) => {
    await act(async () => topics.get("workspace:3:cast")?.({ event_type: "cast.updated", data: next }));
    await settle();
  };
  beforeEach(() => {
    onAirData.match = null;
    vi.mocked(encounterService.getAll).mockResolvedValue({ results: [duel] } as never);
  });

  it("goes to the next step once the match he put on air is read", async () => {
    vi.mocked(castService.update).mockResolvedValue({ ...on, revision: 2 });
    await render({ state: off });
    await press(ru.cast.panel.next.onAir);
    expect(document.activeElement).toBe(document.body);
    onAirData.match = air;
    await announce({ ...on, revision: 3 });
    expect(document.activeElement).toBe(button(STEP.action.bans));
  });

  it("goes to the line of the step that has nothing to press, or to the list when there is no step", async () => {
    onAirData.match = air;
    vi.mocked(castService.update).mockResolvedValue({ ...off, revision: 2 });
    await render({ state: on });
    await press(END);
    expect(document.activeElement?.textContent).toBe(STEP.warned.upcoming);

    await announce({ ...on, revision: 3 });
    vi.mocked(encounterService.getAll).mockResolvedValue({ results: [{ ...duel, status: "completed" }] } as never);
    await act(async () => client.refetchQueries());
    await settle();
    vi.mocked(castService.update).mockResolvedValue({ ...off, next_encounter_id: null, revision: 4 });
    await press(END);
    expect(document.activeElement?.textContent).toBe(ru.cast.panel.picker.finished.replace("{count}", "1"));
  });

  it("stays where it is when another operator changes the match, even after a press that was refused", async () => {
    const { ApiError } = await import("@/lib/api/error");
    vi.mocked(castService.update).mockRejectedValue(new ApiError(409, [{ code: "cast_match_changed", msg: "" }]));
    onAirData.match = air;
    await render({ state: on });
    await press(END);
    expect(castService.update).toHaveBeenCalledWith(3, { encounter_id: null, seen_encounter_id: 1 });
    const setup = button("Настройка OBS")!;
    setup.focus();
    await announce({ ...off, revision: 2 });
    expect(document.activeElement).toBe(setup);
    setup.blur();
    await announce({ ...on, revision: 3 });
    expect(document.activeElement).toBe(document.body);
  });
});

describe("the files for OBS", () => {
  const files = ru.cast.panel.setup.file;
  /** What the browser was asked to save, by name. */
  const saved = new Map<string, Blob>();
  beforeEach(() => {
    saved.clear();
    let last: Blob;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      last = blob as Blob;
      return "blob:file";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.set(this.download, last);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const openSetup = async () => {
    await render();
    await act(async () => button("Настройка OBS")?.click());
    await act(async () => button(ru.cast.panel.setup.separate.title)?.click());
  };
  const download = async (name: string) => {
    await act(async () => button(name)?.click());
    await settle();
  };

  it("name each other: the scenes look for the transition under the name it is saved with", async () => {
    const video = new Blob(["webm"]);
    makeStinger.mockResolvedValue(video);
    await openSetup();
    await download(files.scenes);
    await download(files.transition);
    const scenes = JSON.parse(await saved.get("owt-gnc-obs.json")!.text());
    const name = scenes.transitions[0].settings.path.replace("./", "");
    expect(saved.get(name)).toBe(video);
    // The same moment and name for whoever types them into OBS by hand.
    expect(host.textContent).toContain(String(scenes.transitions[0].settings.transition_point));
    expect(host.textContent).toContain(scenes.current_transition);
  });

  it("say so when the browser cannot make the transition, and save nothing", async () => {
    makeStinger.mockRejectedValue(new Error("no encoder"));
    await openSetup();
    await download(files.transition);
    expect(notify.error).toHaveBeenCalledWith(files.transitionFailed);
    expect(saved.size).toBe(0);
  });
});

it("lists the parts of the style on air by scene, each with its own address", async () => {
  await render();
  await act(async () => button("Настройка OBS")?.click());
  await act(async () => button(ru.cast.panel.setup.single.title)?.click());
  await act(async () => button("Сетка")?.click());
  const copy = host.querySelector(`[aria-label="Скопировать: Сетка, ${ru.cast.layers.data.bracket}"]`);
  const { w, h } = TEMPLATE_DOCUMENT.scenes.bracket.layers.find((layer) => layer.type === "bracket")!;
  expect(copy?.parentElement?.textContent).toContain(`${w}x${h}`);
  expect(copy?.parentElement?.textContent).toContain(`${window.location.origin}/cast/3/bracket?layer=bracket`);
});

it("offers no address of the previous style while the next one is on its way", async () => {
  const styleOf = (id: number, name: string) => {
    const layer = { ...TEMPLATE_DOCUMENT.scenes.bracket.layers.find(({ type }) => type === "bracket")!, name };
    const scenes = { ...TEMPLATE_DOCUMENT.scenes, bracket: { background: null, backdrop: null, layers: [layer] } };
    return { id, revision: 1, assets: [], document: { ...TEMPLATE_DOCUMENT, scenes } } as never;
  };
  const showsBracketOf = async (name: string) => {
    const fold = button("Сетка");
    if (fold?.getAttribute("aria-expanded") === "false") await act(async () => fold.click());
    return host.querySelector(`[aria-label="Скопировать: Сетка, ${name}"]`) !== null;
  };
  let arrive: (style: never) => void = () => {};
  vi.mocked(castService.getCurrentStyle)
    .mockResolvedValueOnce(styleOf(1, "First"))
    .mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
  await render({ state: { ...state, style_id: 1, style_revision: 1 } });
  await act(async () => button("Настройка OBS")?.click());
  await act(async () => button(ru.cast.panel.setup.single.title)?.click());
  await settle();
  expect(await showsBracketOf("First")).toBe(true);

  await act(async () =>
    topics.get("workspace:3:cast")?.({
      event_type: "cast.updated",
      data: { ...state, revision: 2, style_id: 2, style_revision: 1 }
    })
  );
  await settle();
  expect(await showsBracketOf("First")).toBe(false);

  await act(async () => arrive(styleOf(2, "Second")));
  await settle();
  expect(await showsBracketOf("Second")).toBe(true);
});
