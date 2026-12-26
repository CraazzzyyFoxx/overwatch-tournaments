// @vitest-environment happy-dom
//
// What went wrong, on the player's own card: the organizer's reason, "in reserve" instead of "you are in", and a bot
// Discord does not let through, with a check that sends the missed message again.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { notificationQueryKeys } from "@/lib/notifications/query-keys";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import type { Registration } from "@/types/registration.types";
import type { Tournament } from "@/types/tournament.types";

import { MyRegistrationCard } from "./MyRegistrationCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getMyRegistration = vi.fn();
vi.mock("@/services/registration.service", () => ({
  default: { getMyRegistration: (...args: unknown[]) => getMyRegistration(...args) }
}));
vi.mock("@/services/encounter.service", () => ({ default: { getAll: async () => ({ results: [] }) } }));
const getTeams = vi.fn();
vi.mock("@/services/team.service", () => ({ default: { getAll: (...args: unknown[]) => getTeams(...args) } }));
vi.mock("@/services/discipline.service", async () => {
  const { disciplineServiceMock } = await import("@/test/discipline-metadata");
  return disciplineServiceMock;
});
const preferences = vi.fn();
const discordDm = vi.fn();
const checkDiscordDm = vi.fn();
vi.mock("@/services/notification.service", () => ({
  default: {
    preferences: () => preferences(),
    discordDm: () => discordDm(),
    checkDiscordDm: () => checkDiscordDm()
  }
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() } }));

const CARD = en.registration.myCard;

const tournament = {
  id: 88,
  workspace_id: 3,
  name: "Anak Cup",
  slug: "anak-cup",
  discipline: "overwatch",
  status: "live",
  stages: [],
  flow_nodes: [
    { id: 21, kind: "registration", status: "closed", config: { check_in: true }, schedule: [] },
    { id: 22, kind: "formation", status: "completed", config: {}, schedule: [], pool_registration_node_ids: [21] }
  ]
} as unknown as Tournament;

const entry = {
  id: 401,
  user_id: 7,
  registration_node_id: 21,
  status: "approved",
  checked_in: true,
  answers: {},
  roles: [],
  admission: { decision: "admitted", requirements: [], blockers: [], overridden: [], checked_in: true, ready: true }
} as unknown as Registration;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.clearAllMocks();
  getTeams.mockResolvedValue({ results: [] });
  preferences.mockResolvedValue({ discord_linked: true });
  discordDm.mockResolvedValue({ state: "ok" });
  useAuthProfileStore.setState({ status: "authenticated", user: { id: 5, linkedPlayers: [] } as never, error: undefined });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function mount(changes: Partial<Registration> = {}) {
  const registration = { ...entry, ...changes };
  getMyRegistration.mockResolvedValue(registration);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <MyRegistrationCard
            registration={registration}
            canCheckIn={false}
            onCheckIn={() => {}}
            onWithdraw={() => {}}
            isCheckingIn={false}
            isWithdrawing={false}
            tournament={tournament}
            form={null}
            columns={[]}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  for (let turn = 0; turn < 5; turn += 1) await pass(10);
  return client;
}

describe("the entry's state", () => {
  it("shows the organizer's reason under the status", async () => {
    await mount({ status: "rejected", checked_in: false, status_reason: "No rank" });
    expect(container.textContent).toContain("Reason: No rank");
  });

  it("says a checked-in player the teams were formed without is in reserve", async () => {
    await mount();
    expect(container.textContent).toContain(en.registration.nextStep.noTeam.title);
    expect(container.textContent).not.toContain(CARD.checkInSuccess);
  });

  it("keeps the confirmation of a player who is on a team", async () => {
    getTeams.mockResolvedValue({
      results: [{ id: 1, name: "Alpha", players: [{ id: 9, user_id: 7, is_substitution: false }] }]
    });
    await mount();
    expect(container.textContent).toContain(CARD.checkInSuccess);
  });
});

describe("a bot Discord does not let through", () => {
  const hint = () => container.textContent?.includes(CARD.discordDm.title);
  const check = () =>
    act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent?.trim() === CARD.discordDm.check)
        ?.click()
    );

  it("asks nothing for an account without Discord", async () => {
    preferences.mockResolvedValue({ discord_linked: false });
    await mount();
    expect(discordDm).not.toHaveBeenCalled();
    expect(hint()).toBe(false);
  });

  it("draws nothing while messages go through", async () => {
    await mount();
    expect(discordDm).toHaveBeenCalled();
    expect(hint()).toBe(false);
  });

  it("goes away with a toast once the check gets through", async () => {
    discordDm.mockResolvedValue({ state: "blocked", can_check: true });
    checkDiscordDm.mockResolvedValue({ state: "checking" });
    await mount();
    expect(hint()).toBe(true);

    discordDm.mockResolvedValue({ state: "checking" });
    await check();
    await pass(3_100);
    expect(hint()).toBe(true);
    discordDm.mockResolvedValue({ state: "ok" });
    await pass(3_100);

    expect(checkDiscordDm).toHaveBeenCalledTimes(1);
    expect(hint()).toBe(false);
    expect(notify.success).toHaveBeenCalledWith(CARD.discordDm.arrived);
  });

  it("keeps waiting when a read sent before the check answers after it", async () => {
    discordDm.mockResolvedValue({ state: "blocked", can_check: true });
    checkDiscordDm.mockResolvedValue({ state: "checking" });
    const client = await mount();
    const late = Promise.withResolvers<{ state: string; can_check: boolean }>();
    discordDm.mockReturnValue(late.promise);
    act(() => void client.invalidateQueries({ queryKey: notificationQueryKeys.discordDm() }));
    await check();
    late.resolve({ state: "blocked", can_check: true });
    await pass(10);

    expect(client.getQueryData(notificationQueryKeys.discordDm())).toEqual({ state: "checking" });
  });

  it("stays without a toast when the bot is refused again", async () => {
    discordDm.mockResolvedValue({ state: "blocked", can_check: true });
    checkDiscordDm.mockResolvedValue({ state: "checking" });
    await mount();
    await check();
    await pass(3_100);
    expect(hint()).toBe(true);
    expect(notify.success).not.toHaveBeenCalled();
  });

  it("follows a check found under way for 30 seconds, and asks about it again on a press", async () => {
    discordDm.mockResolvedValue({ state: "checking" });
    await mount();
    await pass(31_000);
    const asked = discordDm.mock.calls.length;
    expect(asked).toBeGreaterThan(8);
    await pass(30_000);
    expect(discordDm).toHaveBeenCalledTimes(asked);
    expect(hint()).toBe(true);

    discordDm.mockResolvedValue({ state: "ok" });
    await check();
    await pass(10);
    expect(checkDiscordDm).not.toHaveBeenCalled();
    expect(notify.success).toHaveBeenCalledWith(CARD.discordDm.arrived);
  });

  it("asks nothing more once the card is gone", async () => {
    discordDm.mockResolvedValue({ state: "checking" });
    await mount();
    const asked = discordDm.mock.calls.length;
    act(() => root.unmount());
    await pass(30_000);
    expect(discordDm).toHaveBeenCalledTimes(asked);
    root = createRoot(container);
  });

  it("offers no check when nothing missed is worth sending", async () => {
    discordDm.mockResolvedValue({ state: "blocked", can_check: false });
    await mount();
    expect(hint()).toBe(true);
    expect(Array.from(container.querySelectorAll("button")).map((button) => button.textContent?.trim())).not.toContain(
      CARD.discordDm.check
    );
  });
});
