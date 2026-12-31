// @vitest-environment happy-dom
//
// Publishing a hidden tournament from its overview. What is pinned here:
//  1. the dialog names what is missing, warns and never blocks, and the request carries `is_hidden` alone;
//  2. it never claims a readiness it could not check, nor an audience or an announcement there will not be;
//  3. without `tournament.update` there is nothing to press.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, forwardRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminQueryKeys } from "@/lib/admin/query-keys";
import { useWorkspaceStore } from "@/stores/workspace.store";

import OverviewTabPage from "./page";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getTournament = vi.fn();
const getTournamentReadiness = vi.fn();
const updateTournament = vi.fn();
const granted = new Set<string>();

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "7" }),
  usePathname: () => "/admin/tournaments/7/overview",
  useRouter: () => ({ push: vi.fn() })
}));
vi.mock("next/link", () => ({
  default: forwardRef<
    HTMLAnchorElement,
    { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>
  >(function Link({ href, children, ...props }, ref) {
    return (
      <a ref={ref} href={href} {...props}>
        {children}
      </a>
    );
  })
}));
vi.mock("@/services/admin.service", () => ({
  default: {
    getTournament: (...args: unknown[]) => getTournament(...args),
    getStages: async () => [],
    getTournamentReadiness: (...args: unknown[]) => getTournamentReadiness(...args),
    updateTournament: (...args: unknown[]) => updateTournament(...args)
  }
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ canAccessPermission: (permission: string) => granted.has(permission) })
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn() } }));
vi.mock("./PhaseStepper", () => ({ PhaseStepper: () => null }));
vi.mock("../components/voice/TournamentVoiceSummary", () => ({ TournamentVoiceSummary: () => null }));

const tournament = (overrides: object = {}) => ({
  id: 7,
  name: "Cup",
  workspace_id: 3,
  status: "announcement",
  is_hidden: true,
  flow_nodes: [{ id: 1, kind: "registration", status: "draft", config: {}, schedule: [] }],
  ...overrides
});

const ready = {
  tournament_id: 7,
  status: "announcement",
  formation_modes: ["balancer"],
  schedule_configured: true,
  grid_selected: true,
  stages_total: 2,
  stage_slots_filled: true,
  bracket_generated: true,
  duel_encounters_total: 10,
  duel_encounters_with_logs: 0,
  logs_used: false,
  log_channel_set: null,
  standings_recalc_pending: false,
  pregame_configured: true,
  pregame_rounds_blocked: 0,
  pregame_stages: [],
  registration_form_configured: true,
  registrations_pending: 1,
  registrations_approved: 3,
  registrations_checked_in: 2,
  registrations_ranked: 3,
  pool_ready: 3,
  pool_need_fix: 0,
  balance_saved: false,
  balance_exported_at: null,
  draft_session_status: null,
  results_overdue: 0,
  results_pending_confirmation: 0,
  results_disputed: 0,
  achievements_status: "done"
};

let root: Root | undefined;
let client: QueryClient;

/** Lets the pending queries and mutations answer and their renders land. */
async function settle() {
  for (let turn = 0; turn < 5; turn += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function open(overrides: object = {}, readiness?: object) {
  getTournament.mockResolvedValue(tournament(overrides));
  if (readiness) getTournamentReadiness.mockResolvedValue(readiness);
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <OverviewTabPage />
      </QueryClientProvider>
    );
  });
  await settle();
}

const dialog = () => document.querySelector('[role="alertdialog"]');

/** The button with exactly this text, inside the dialog when one is open. */
const button = (text: string) =>
  [...(dialog() ?? document).querySelectorAll("button")].find((node) => node.textContent?.trim() === text);

async function press(text: string) {
  const node = button(text);
  if (!node) throw new Error(`no button "${text}"`);
  await act(async () => node.click());
  await settle();
}

beforeEach(() => {
  granted.clear();
  granted.add("tournament.update");
  getTournament.mockReset();
  getTournamentReadiness.mockReset().mockResolvedValue(ready);
  updateTournament.mockReset().mockResolvedValue(tournament({ is_hidden: false }));
  useWorkspaceStore.setState({ workspaces: [{ id: 3, is_hidden: false }] as never });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = "";
});

describe("publishing from the overview", () => {
  it("names what is missing, publishes anyway and sends only is_hidden", async () => {
    await open({}, { ...ready, schedule_configured: false, registration_form_configured: false });
    await press("Publish");
    expect(dialog()?.textContent).toContain("The setup is not finished, but you can publish anyway:");
    expect([...dialog()!.querySelectorAll("li a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Phase schedule", "/admin/tournaments/7/settings/schedule"],
      ["Registration form", "/admin/tournaments/7/settings/registration"]
    ]);
    await press("Publish");
    expect(updateTournament.mock.calls).toEqual([[7, { is_hidden: false }]]);
    expect(dialog()).toBeNull();
  });

  it("asks about the setup only, not about the work that comes after publishing", async () => {
    const running = { status: "live", flow_nodes: [{ id: 1, kind: "registration", status: "open", config: {}, schedule: [] }] };
    // Registrations to review, no balance, no stages and no bracket: all open, all later.
    const later = { ...ready, stages_total: 0, bracket_generated: false, pregame_configured: false };
    await open(running, later);
    // The checklist itself still has them.
    expect(document.body.textContent).toContain("Bracket generated");
    await press("Publish");
    expect(dialog()?.textContent).toContain("The setup is ready.");
    expect(dialog()?.querySelectorAll("li a")).toHaveLength(0);

    getTournamentReadiness.mockResolvedValue({ ...later, grid_selected: false });
    await act(async () => void client.invalidateQueries({ queryKey: ["admin", "tournament", 7, "readiness"] }));
    await settle();
    expect([...dialog()!.querySelectorAll("li a")].map((a) => a.textContent)).toEqual(["Division grid"]);
    expect(dialog()?.textContent).not.toContain("The setup is ready.");
  });

  it("does not count items masked outside the setup as unchecked", async () => {
    await open({}, { ...ready, results_disputed: null });
    await press("Publish");
    expect(dialog()?.textContent).toContain("The setup is ready.");
    expect(dialog()?.textContent).not.toContain("not everything was checked");
  });

  it("takes the answer at once and leaves the dashboard stale", async () => {
    await open();
    client.setQueryData(adminQueryKeys.dashboard(3), { cards: [] });
    // The refetch after publishing never lands.
    getTournament.mockReturnValue(Promise.withResolvers().promise);
    await press("Publish");
    await press("Publish");
    expect(document.body.textContent).toContain("Lifecycle checklist");
    expect(document.body.textContent).not.toContain("Publish");
    expect(client.getQueryState(adminQueryKeys.dashboard(3))?.isInvalidated).toBe(true);
  });

  it("says what publishing does when all is ready", async () => {
    await open();
    await press("Publish");
    const text = dialog()?.textContent;
    expect(text).toContain("The setup is ready.");
    expect(text).toContain("Anyone will be able to open the tournament page");
    expect(text).toContain("Publishing itself sends no messages");
    expect(text).toContain("Registration is not open yet. Publishing does not open it.");
  });

  it("warns that an open registration will not be announced", async () => {
    await open({
      status: "live",
      flow_nodes: [{ id: 1, kind: "registration", status: "open", config: {}, schedule: [] }]
    });
    await press("Publish");
    expect(dialog()?.textContent).toContain("Registration is already open");
    expect(dialog()?.textContent).toContain("Publishing does not announce it.");
    // Nor does it promise that opening it again would: that depends on more than the reopening.
    expect(dialog()?.textContent).not.toContain("open it again");
    expect(dialog()?.textContent).not.toContain("Registration is not open yet");
  });

  it("calls registration open while a check-in still takes late sign-ups", async () => {
    await open({
      status: "live",
      flow_nodes: [
        { id: 1, kind: "registration", status: "check_in", config: { allow_late_registration: true }, schedule: [] },
        { id: 2, kind: "registration", status: "draft", config: {}, schedule: [] }
      ]
    });
    await press("Publish");
    expect(dialog()?.textContent).toContain("Registration is already open");
    expect(dialog()?.textContent).not.toContain("Registration is not open yet");
  });

  it("does not promise a public page in a hidden community", async () => {
    useWorkspaceStore.setState({ workspaces: [{ id: 3, is_hidden: true }] as never });
    await open();
    await press("Publish");
    expect(dialog()?.textContent).toContain("only its members will see the tournament");
    expect(dialog()?.textContent).not.toContain("Anyone will be able to open");
  });

  it("does not guess who will see it when the community is not loaded", async () => {
    useWorkspaceStore.setState({ workspaces: [] });
    await open();
    await press("Publish");
    expect(dialog()?.textContent).toContain("If the community is hidden, only its members will see it.");
    expect(dialog()?.textContent).not.toContain("Anyone will be able to open");
  });

  it("gives no verdict while the checklist is being read again", async () => {
    await open();
    await press("Publish");
    const { promise, resolve } = Promise.withResolvers();
    getTournamentReadiness.mockReturnValue(promise);
    await act(async () => void client.invalidateQueries({ queryKey: ["admin", "tournament", 7, "readiness"] }));
    await settle();
    expect(dialog()?.textContent).toContain("Checking the setup…");
    expect(dialog()?.textContent).not.toContain("The setup is ready.");

    resolve({ ...ready, grid_selected: false });
    await settle();
    expect(dialog()?.textContent).not.toContain("Checking the setup…");
    expect(dialog()?.textContent).toContain("Division grid");
  });

  it("does not claim readiness it could not check", async () => {
    getTournamentReadiness.mockRejectedValue(new Error("down"));
    await open();
    await press("Publish");
    expect(dialog()?.textContent).toContain("Could not check the setup.");
    expect(dialog()?.textContent).not.toContain("The setup is ready.");
  });

  it("says that items masked by permissions were not checked", async () => {
    await open({}, { ...ready, registrations_approved: null, registration_form_configured: null });
    await press("Publish");
    expect(dialog()?.textContent).toContain("You cannot see some setup items, so not everything was checked.");
    expect(dialog()?.textContent).not.toContain("The setup is ready.");
  });

  it("opens the same dialog from the checklist row", async () => {
    await open();
    await press("Publish the tournament");
    expect(dialog()?.textContent).toContain("Publish “Cup”?");
  });

  it("offers nothing without tournament.update", async () => {
    granted.clear();
    await open();
    expect(button("Publish")).toBeUndefined();
    expect(button("Publish the tournament")).toBeUndefined();
    expect(document.body.textContent).toContain("Publish the tournament");
  });

  it("offers nothing on a visible tournament", async () => {
    await open({ is_hidden: false });
    expect(document.body.textContent).toContain("Lifecycle checklist");
    expect(document.body.textContent).not.toContain("Publish");
  });

  it("keeps the dialog open when publishing fails", async () => {
    updateTournament.mockRejectedValue(new Error("down"));
    await open();
    await press("Publish");
    await press("Publish");
    expect(updateTournament).toHaveBeenCalledTimes(1);
    expect(dialog()).not.toBeNull();
  });
});
