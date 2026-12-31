// @vitest-environment happy-dom
//
// Every address in the settings index against the real settings pages and account dialog: each offered entry is
// followed the way ⌘K follows it, and has to end on its own row or card. A renamed id, a card the page does not draw
// for this tournament, or a row on another registration node fails here by name. Only the API is a fixture.
import { existsSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import AdmissionPage from "@/app/admin/tournaments/[id]/settings/admission/page";
import ChallongePage from "@/app/admin/tournaments/[id]/settings/challonge/page";
import DangerPage from "@/app/admin/tournaments/[id]/settings/danger/page";
import DiscordPage from "@/app/admin/tournaments/[id]/settings/discord/page";
import GeneralPage from "@/app/admin/tournaments/[id]/settings/general/page";
import LinksPage from "@/app/admin/tournaments/[id]/settings/links/page";
import PreGamePage from "@/app/admin/tournaments/[id]/settings/pre-game/page";
import PreviewPage from "@/app/admin/tournaments/[id]/settings/preview/page";
import PrizesPage from "@/app/admin/tournaments/[id]/settings/prizes/page";
import RegistrationPage from "@/app/admin/tournaments/[id]/settings/registration/page";
import ReportFormPage from "@/app/admin/tournaments/[id]/settings/report-form/page";
import RosterPage from "@/app/admin/tournaments/[id]/settings/roster/page";
import RulesPage from "@/app/admin/tournaments/[id]/settings/rules/page";
import SchedulePage from "@/app/admin/tournaments/[id]/settings/schedule/page";
import type { SettingsSection } from "@/app/admin/tournaments/[id]/tab-guards";
import AccountSettingsDialog from "@/components/account-settings/AccountSettingsDialog";
import en from "@/i18n/messages/en.json";
import { revealSetting, type SettingAnchor } from "@/lib/reveal-setting";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useAuthProfileStore, type AuthProfile } from "@/stores/auth-profile.store";
import { catalogEntity } from "@/test/catalog";
import type { Tournament } from "@/types/tournament.types";
import { tournamentSettingTarget, visibleAccountSettings, visibleTournamentSettings } from "./settings-search";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { answer, lazy } = vi.hoisted(() => ({
  answer: vi.fn<(path: string) => unknown>(),
  lazy: [] as Promise<void>[]
}));

// A page's lazy body starts loading with the page. An import takes real time, which the fake clock below runs past, so
// every one of them has to be in before the first test.
vi.mock("next/dynamic", () => ({
  default: (load: () => Promise<ComponentType | { default: ComponentType }>) => {
    let Body: ComponentType;
    lazy.push(load().then((loaded) => void (Body = "default" in loaded ? loaded.default : loaded)));
    return (props: object) => <Body {...props} />;
  }
}));

/** Longer than the helper waits for a row on a card that has loaded: a skeleton it took for the card fails here. */
const SLOW_MS = 2_500;

vi.mock("@/lib/api/fetch", () => ({
  apiFetch: async (path: string) => {
    await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
    const body = answer(path.split("?")[0]);
    if (body === undefined) throw new Error(`no fixture for ${path}`);
    // Not a `Response`: its body is a stream, read in real time as well.
    return { json: async () => structuredClone(body) };
  }
}));
vi.mock("@/services/discipline.service", async () => (await import("@/test/discipline-metadata")).disciplineServiceMock);
vi.mock("@/components/kit/AuditTrailSheet", () => ({ AuditTrailButton: () => null }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "7" }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() })
}));

const PAGES: Record<SettingsSection, ComponentType> = {
  general: GeneralPage,
  rules: RulesPage,
  prizes: PrizesPage,
  schedule: SchedulePage,
  roster: RosterPage,
  registration: RegistrationPage,
  admission: AdmissionPage,
  "pre-game": PreGamePage,
  "report-form": ReportFormPage,
  links: LinksPage,
  challonge: ChallongePage,
  discord: DiscordPage,
  preview: PreviewPage,
  danger: DangerPage
};

// A lazy body may hold another one.
for (let loaded = 0; loaded < lazy.length; loaded += 1) await lazy[loaded];

const registration = (id: number, intake: "solo" | "team") => ({
  id,
  kind: "registration",
  name: `Registration ${id}`,
  status: "draft",
  config: { intake },
  schedule: [],
  stage_id: null
});
const tournament = (flow_nodes: unknown[]) =>
  ({
    id: 7,
    workspace_id: 3,
    discipline: "overwatch",
    name: "Cup",
    slug: "cup",
    is_hidden: true,
    start_date: "2027-01-10",
    end_date: "2027-01-11",
    stages: [],
    sponsors: [],
    identity_provider: "battlenet",
    flow_nodes
  }) as unknown as Tournament;

const OWNER: AuthProfile = {
  username: "owner",
  roles: [],
  permissions: [],
  denies: [],
  isSuperuser: false,
  workspaces: [{ workspace_id: 3, slug: "ws", roles: ["owner"], permissions: ["admin.*"] }],
  linkedPlayers: []
};

const BUILT_IN = { enabled: true, required: false };
const PREFERENCES = "/api/v1/notifications/preferences";
const NOTIFIED = { tournament: true, matches: true, team: true, favorites: false, invites: true, staff: true };
const preferences = (staff_workspaces: unknown[]) => ({
  discord_dm: NOTIFIED,
  discord_linked: true,
  staff_workspaces,
  invite_workspaces: []
});
/** The reads the sections wait for before they draw their rows; any other fails and leaves its own error on the page. */
const FIXTURES: Record<string, unknown> = {
  "/api/v1/admin/tournaments/7/team-format": {
    name: "5v5",
    starter_min: 5,
    starter_max: 5,
    substitute_min: 0,
    substitute_max: 0,
    dimensions: [],
    rules: []
  },
  "/api/v1/admin/balancer/tournaments/7/registration-form": null,
  "/api/v1/admin/tournaments/7/pick-ban-configs": { configs: [], revision: "r1", sources: [] },
  "/api/v1/pick-ban-rules/catalog": { leaves: [], constraints: [], groups: { map: [], hero: [] }, presets: [] },
  "/api/v1/admin/stages/tournament/7": [],
  "/api/v1/encounters": { results: [] },
  "/api/v1/catalog/overwatch/map": { results: [] },
  "/api/v1/catalog/overwatch/character": { results: [catalogEntity({ id: 1, name: "Ana", slug: "ana" })] },
  "/api/v1/admin/tournaments/7/report-form": {
    tournament_id: 7,
    built_in_fields: { closeness: BUILT_IN, map_codes: BUILT_IN, comment: BUILT_IN },
    custom_fields: []
  },
  "/api/v1/admin/tournaments/7/voice": {
    settings: { enabled: false, early_teams: false, private: false, category_id: null, staff_role_ids: [] },
    guild_linked: true,
    channels: [],
    warnings: [],
    sync_issues: [],
    last_synced_at: null
  },
  [PREFERENCES]: preferences([{ workspace_id: 3, name: "Community", enabled: true }]),
  "/api/v1/balancer/me/mix-preferences": { points_by_discipline: {}, hero_ban_presets: {}, formation_defaults: {} }
};

let container: HTMLDivElement;
let root: Root;
let shown: Tournament;

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const marked = () => document.querySelector<HTMLElement>("[data-setting-found]");

/** From nothing, as a first visit: every read is on its way again. */
async function show(node: ReactNode) {
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <QueryClientProvider
          key={Math.random()}
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          {node}
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
}

/** What following the anchor ends on, as `card` or `card / row`. */
async function follow(anchor: SettingAnchor) {
  revealSetting(anchor);
  for (let tick = 0; tick < 110 && !marked(); tick += 1) await wait(100);
  // Whatever is still loading arrives: a skeleton outlined for the card is replaced by now, and the outline with it.
  await wait(SLOW_MS);
  const found = marked();
  if (!found) return "nothing";
  const card = found.closest(`#${anchor.group}`)?.id;
  return found.dataset.setting ? `${card} / ${found.dataset.setting}` : found.id;
}

const expected = ({ group, row }: SettingAnchor) => (row ? `${group} / ${row}` : group);

async function followTournament(flow_nodes: unknown[]) {
  useAuthProfileStore.setState({ status: "authenticated", user: OWNER });
  shown = tournament(flow_nodes);
  const access = {
    canUpdateTournament: true,
    canUpdateEncounter: true,
    canTeamRead: true,
    canTeamCreate: true,
    canReadTournamentLink: true,
    canDeleteTournament: true,
    hasDraftFormation: false
  };
  const wrong: string[] = [];
  for (const entry of visibleTournamentSettings(shown, access, () => true)) {
    const { href, anchor } = tournamentSettingTarget(entry, shown, {
      pathname: "/admin/tournaments/7/overview",
      search: new URLSearchParams()
    });
    const route = href.split(/[?#]/)[0].replace("/7/", "/[id]/");
    if (!existsSync(`src/app${route}/page.tsx`)) wrong.push(`${entry.label}: no page at ${route}`);
    if (!anchor) continue;
    window.history.replaceState(null, "", anchor.path);
    const Page = PAGES[entry.section];
    await show(<Page />);
    const found = await follow(anchor);
    if (found !== expected(anchor)) wrong.push(`${entry.label}: ${expected(anchor)}, got ${found}`);
  }
  return wrong;
}

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.scrollIntoView = vi.fn();
  answer.mockImplementation((path) => (path === "/api/v1/admin/tournaments/7" ? shown : FIXTURES[path]));
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => [] }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("leads every tournament entry to its row, the team rows on the team registration", async () => {
  expect(await followTournament([registration(11, "solo"), registration(12, "team")])).toEqual([]);
}, 60_000);

it("offers nothing a tournament without registration nodes does not have", async () => {
  expect(await followTournament([])).toEqual([]);
}, 60_000);

it.each([
  ["an owner", OWNER, FIXTURES[PREFERENCES]],
  // No account to delete, so no such entry; no community to work for, so the staff entry ends on its card alone.
  ["a superuser", { ...OWNER, isSuperuser: true, workspaces: [] }, preferences([])]
])("leads every account entry of %s to its row", async (_, user, answered) => {
  useAuthProfileStore.setState({ status: "authenticated", user });
  answer.mockImplementation((path) => (path === PREFERENCES ? answered : FIXTURES[path]));
  const wrong: string[] = [];
  for (const { tab, group, row, label } of visibleAccountSettings(user.isSuperuser, () => true)) {
    if (!group) continue;
    // Through the dialog itself: it takes the focus as it opens, and focus picks a section there.
    useAccountSettingsModalStore.getState().open(tab);
    await show(<AccountSettingsDialog />);
    const found = await follow({ group, row });
    const wanted = expected({ group, row });
    // A row drawn once per game ends in the game.
    if (found !== wanted && !(row && found?.startsWith(`${wanted}-`))) wrong.push(`${label}: ${wanted}, got ${found}`);
  }
  expect(wrong).toEqual([]);
}, 60_000);
