// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import ru from "@/i18n/messages/ru.json";
import { castQueryKeys } from "@/lib/cast/query-keys";
import castService from "@/services/cast.service";
import encounterService from "@/services/encounter.service";
import type { CastLobbyPlayer } from "@/types/cast.types";

import { LiveLog } from "./LiveLog";
import { LobbyCall } from "./LobbyCall";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/services/encounter.service", () => ({ default: { getEncounter: vi.fn() } }));
vi.mock("@/services/cast.service", () => ({ default: { getState: vi.fn(), getControl: vi.fn(), update: vi.fn() } }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() } }));

const LOBBY = ru.cast.panel.lobby;
const state = {
  workspace_id: 3,
  tournament_id: 50,
  encounter_id: 9,
  next_encounter_id: null,
  lobby: null,
  next_lobby: null,
  wait_until: "2026-01-01T00:07:30Z",
  server_time: "2026-01-01T00:00:00Z",
  caster_hosts: true
} as ReceivedCastState;
const players: CastLobbyPlayer[] = [
  { team_id: 71, name: "Aria", battletag: "Aria#11" },
  { team_id: 72, name: "Bo", battletag: null },
  { team_id: 71, name: "Cy", battletag: "Cy#33" }
];

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
async function render(patch: Partial<ReceivedCastState> = {}, encounterId = 9) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(castQueryKeys.crew(3), { invite_tag: "Caster#2130", aired: [], players });
  const shown = { ...state, receivedAt: Date.now(), ...patch };
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="ru" timeZone="UTC" messages={ru}>
          <LobbyCall state={shown} encounterId={encounterId} />
          <LiveLog state={shown} encounterId={encounterId} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await settle();
}
const hostSwitch = () => host.querySelector<HTMLButtonElement>('[role="switch"]');

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.mocked(encounterService.getEncounter).mockResolvedValue({
    teams: [
      { team_id: 71, name: "Red" },
      { team_id: 72, name: "Blue" }
    ]
  } as never);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it("lists the players to invite by team, with a BattleTag to copy or a mark that there is none", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  await render();
  const team = (name: string) => host.querySelector(`section[aria-label="${name}"]`);
  expect(team("Red")?.querySelectorAll("li")).toHaveLength(2);
  expect(team("Blue")?.textContent).toContain(`Bo${LOBBY.hosts.noTag}`);
  expect(team("Blue")?.querySelector("button")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Скопировать: Cy#33"]')?.click());
  expect(writeText).toHaveBeenCalledWith("Cy#33");
  vi.unstubAllGlobals();
  // The teams invite nobody.
  expect(host.textContent).not.toContain("Caster#2130");
});

it("switches who makes the lobby, before the answer and after it", async () => {
  vi.mocked(castService.update).mockReturnValue(new Promise(() => {}));
  await render({ caster_hosts: false });
  expect(host.textContent).toContain("Команды пригласят Caster#2130");
  expect(host.textContent).not.toContain("Aria");
  await act(async () => hostSwitch()?.click());
  await settle();
  expect(castService.update).toHaveBeenCalledWith(3, { caster_hosts: true });
  expect(hostSwitch()?.getAttribute("aria-checked")).toBe("true");

  await render({ lobby: "joined" });
  expect(hostSwitch()).not.toBeNull();
  expect(host.textContent).toContain(LOBBY.hosts.joined);
});

it("does not show the players of the match on air as those of the next one", async () => {
  await render({ next_encounter_id: 10 }, 10);
  expect(host.textContent).toContain(LOBBY.hosts.later);
  expect(host.textContent).not.toContain("Aria#11");
});

it("sends a caster whose browser cannot read folders to one that can", async () => {
  await render();
  expect(host.textContent).toContain(ru.cast.panel.live.unsupported);
  await render({ caster_hosts: false });
  expect(host.textContent).not.toContain(ru.cast.panel.live.unsupported);
});
