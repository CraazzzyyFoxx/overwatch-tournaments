// @vitest-environment happy-dom
// Two organizers on one formation: what a read of the other's save does to edits this page has not saved yet.
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";
import balancerAdminService from "@/services/balancer-admin.service";
import type { InternalBalancePayload, SavedBalance } from "@/types/balancer-admin.types";
import type { BalancerConfig } from "@/types/balancer.types";

import type { BalancerActionsPanel } from "./BalancerActionsPanel";
import type { BalancerConfigDrawer } from "./BalancerConfigDrawer";
import type { BalancerEditorPanel } from "./BalancerEditorPanel";
import { BalancerMainPageClient } from "./BalancerMainPageClient";
import type { PresetRunPanel } from "./PresetRunPanel";

const page = vi.hoisted(() => ({}) as Record<"editor" | "actions" | "drawer" | "run", unknown>);
const editor = () => page.editor as ComponentProps<typeof BalancerEditorPanel>;
const actions = () => page.actions as ComponentProps<typeof BalancerActionsPanel>;
const run = () => page.run as ComponentProps<typeof PresetRunPanel>;
const drawer = () => page.drawer as ComponentProps<typeof BalancerConfigDrawer>;

vi.mock("next/dynamic", () => ({
  default: () => (props: object) => {
    if ("selectedPresetLabel" in props) page.drawer = props;
    return null;
  }
}));
vi.mock("./BalancerEditorPanel", () => ({ BalancerEditorPanel: (props: object) => ((page.editor = props), null) }));
vi.mock("./BalancerActionsPanel", () => ({ BalancerActionsPanel: (props: object) => ((page.actions = props), null) }));
vi.mock("./TeamDistributionPanel", () => ({ TeamDistributionPanel: () => null }));
vi.mock("./BalancerPresenceStack", () => ({ BalancerPresenceStack: () => null }));
vi.mock("@/app/balancer/components/BalancingPoolSidebar", () => ({ BalancingPoolSidebar: () => null }));
vi.mock("@/app/balancer/components/WorkspacePlayersSidebar", () => ({ WorkspacePlayersSidebar: () => null }));
vi.mock("@/app/balancer/components/PresetRunPanel", () => ({
  PresetRunPanel: (props: object) => ((page.run = props), null)
}));
vi.mock("@/components/kit/FlowNodeSelect", () => ({ FlowNodeSelect: () => null }));
vi.mock("@/components/tournaments/FlowNodeControls", () => ({ FlowNodeControls: () => null }));
vi.mock("@/app/balancer/components/useBalancerTournamentId", () => ({ useBalancerTournamentId: () => 80 }));
vi.mock("@/app/balancer/components/useBalancerRealtime", () => ({
  balancerRealtimeTopic: () => null,
  useBalancerRealtime: () => ({ registerLocalJob: () => {} })
}));
vi.mock("@/hooks/useFlowNodeParam", () => ({ FLOW_NODE_PARAM: "node", useFlowNodeParam: () => 5 }));
vi.mock("@/hooks/useFlowPath", () => ({ useFlowPath: () => ({ plan: () => [], describeSteps: () => null }) }));
vi.mock("@/hooks/useQueryParams", () => ({ useQueryParams: () => ({ setParams: () => {} }) }));
vi.mock("@/hooks/useCurrentWorkspace", () => ({ useTournamentDivisionGridVersion: () => null }));
vi.mock("@/hooks/useDisciplineMetadata", () => ({ useDisciplineMetadata: () => ({ data: undefined }) }));
vi.mock("@/hooks/useDraftData", () => ({ useDraftPlayerCardPrefetch: () => () => {} }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ canAccessPermission: () => true }) }));
vi.mock("@/hooks/usePoolRegistrations", () => ({
  usePoolRegistrations: () => ({ data: undefined, isComplete: false, isLoading: false, isError: false })
}));
vi.mock("@/lib/tournament/overview-query", () => ({
  tournamentOverviewQueryOptions: (id: number) => ({
    queryKey: ["tournament", id],
    queryFn: async () => ({ id, workspace_id: 1, discipline: "overwatch", flow_nodes: [] })
  })
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), apiError: vi.fn() }
}));
vi.mock("@craazzzyyfoxx/admin-kit/provider", () => ({
  useDescribeError: () => (error: Error) => ({ message: error.message })
}));
vi.mock("@/services/balancer.service", () => ({
  default: {
    getConfig: async () => ({ defaults: { population_size: 200 }, presets: {}, limits: {}, fields: [] })
  }
}));
vi.mock("@/services/balancer-admin.service", () => ({
  default: {
    getBalance: vi.fn(),
    getTournamentConfig: vi.fn(),
    saveBalance: vi.fn(),
    exportBalance: vi.fn(),
    upsertTournamentConfig: vi.fn(),
    listStatusCatalog: async () => [],
    getWorkspaceBalancerConfig: async () => null
  }
}));
const service = vi.mocked(balancerAdminService);

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** What the server holds; every save stamps the next minute. */
let server: { balance: SavedBalance; config: BalancerConfig };
let minute: number;

const teams = (name: string): InternalBalancePayload => ({ teams: [{ id: 1, name, average_mmr: 2500, roster: {} }] });
const persist = (result_json: InternalBalancePayload) => {
  server.balance = {
    ...server.balance,
    result_json,
    saved_at: `2027-01-01T10:${String(++minute).padStart(2, "0")}:00Z`
  };
  return server.balance;
};

let root: Root;
let container: HTMLElement;
let queryClient: QueryClient;

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const refetch = async (queryKey: readonly unknown[]) => {
  await act(() => queryClient.invalidateQueries({ queryKey }));
  await settle();
};
const teamOnScreen = () => editor().activeVariant?.payload.teams[0]?.name;
const warnsOfNewerSave = () => container.textContent?.includes(en.balancerTool.page.newerSave.title);

beforeEach(async () => {
  minute = 0;
  server = {
    balance: { id: 9, tournament_id: 80, config_json: null, exported_at: null, teams: [] } as unknown as SavedBalance,
    config: { population_size: 100 }
  };
  persist(teams("Saved"));
  service.getBalance.mockImplementation(async () => server.balance);
  service.getTournamentConfig.mockImplementation(async () => ({ config_json: server.config }) as never);
  service.saveBalance.mockImplementation(async (_tournament, _node, { result_json }) => persist(result_json));
  service.upsertTournamentConfig.mockImplementation(async (_tournament, _node, { config_json }) => {
    server.config = config_json as BalancerConfig;
    return { config_json } as never;
  });

  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  root = createRoot(container);
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QueryClientProvider client={queryClient}>
          <BalancerMainPageClient />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
  await settle();
  expect(teamOnScreen()).toBe("Saved");
});
afterEach(() => {
  act(() => root.unmount());
  vi.clearAllMocks();
});

const readBalance = () => refetch(balancerQueryKeys.publicBalance(80, 5));
const readConfig = () => refetch(balancerQueryKeys.tournamentConfig(80, 5));

it("shows another organizer's balance when nothing here is unsaved", async () => {
  persist(teams("Theirs"));
  await readBalance();

  expect(teamOnScreen()).toBe("Theirs");
  expect(warnsOfNewerSave()).toBe(false);
});

it("keeps unsaved edits when another organizer saves, and says a newer balance exists", async () => {
  act(() => editor().onChangePayload(teams("Mine")));
  expect(warnsOfNewerSave()).toBe(false);
  persist(teams("Theirs"));
  await readBalance();

  expect(teamOnScreen()).toBe("Mine");
  expect(actions().isBalanceSaved).toBe(false);
  expect(warnsOfNewerSave()).toBe(true);
});

it("does not call an export of the same save a newer balance", async () => {
  act(() => editor().onChangePayload(teams("Mine")));
  server.balance = { ...server.balance, exported_at: "2027-01-01T11:00:00Z" };
  await readBalance();

  expect(teamOnScreen()).toBe("Mine");
  expect(warnsOfNewerSave()).toBe(false);
});

it("takes the server's copy after the organizer's own save", async () => {
  act(() => editor().onChangePayload(teams("Mine")));
  service.saveBalance.mockImplementation(async () => persist(teams("Mine, as stored")));
  act(() => actions().onSaveBalance());
  await settle();

  expect(teamOnScreen()).toBe("Mine, as stored");
  expect(actions().isBalanceSaved).toBe(true);

  persist(teams("Theirs"));
  await readBalance();
  expect(teamOnScreen()).toBe("Theirs");
});

it("counts the balance as saved when the export after it is refused", async () => {
  act(() => editor().onChangePayload(teams("Mine")));
  service.exportBalance.mockRejectedValue(new Error("refused"));
  act(() => actions().onExportBalance());
  await settle();

  expect(server.balance.result_json.teams[0]?.name).toBe("Mine");
  expect(actions().isBalanceSaved).toBe(true);
  expect(warnsOfNewerSave()).toBe(false);
});

it("takes another organizer's settings while the draft is untouched", async () => {
  act(() => run().onOpenSettings());
  server.config = { population_size: 300 };
  await readConfig();

  expect(drawer().config).toEqual({ population_size: 300 });
  expect(drawer().dirty).toBe(false);
});

it("cancels an edited settings draft to what is saved now, not to what was saved when it was opened", async () => {
  act(() => run().onOpenSettings());
  act(() => drawer().onChange({ population_size: 150 }));
  server.config = { population_size: 300 };
  await readConfig();
  act(() => drawer().onCancel());

  expect(drawer().config).toEqual({ population_size: 300 });
  expect(drawer().dirty).toBe(false);
});

it("keeps an edited settings draft when another organizer saves theirs, until it is saved", async () => {
  act(() => drawer().onChange({ population_size: 150 }));
  server.config = { population_size: 300 };
  await readConfig();

  expect(drawer().config).toEqual({ population_size: 150 });
  expect(drawer().dirty).toBe(true);

  act(() => drawer().onSave());
  await settle();
  expect(server.config).toEqual({ population_size: 150 });
  expect(drawer().dirty).toBe(false);

  server.config = { population_size: 400 };
  await readConfig();
  expect(drawer().config).toEqual({ population_size: 400 });
});
