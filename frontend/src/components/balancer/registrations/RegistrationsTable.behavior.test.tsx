// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuditTrailProvider } from "@/components/kit/AuditTrailSheet";
import { en as kitMessages } from "@craazzzyyfoxx/admin-kit/messages";
import en from "@/i18n/messages/en.json";
import type { AdminRegistration } from "@/types/balancer-admin.types";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import RegistrationsTable from "./RegistrationsTable";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const listRegistrations = vi.fn();
const metadata = vi.fn();
const getRegistrationForm = vi.fn();
const listStatusCatalog = vi.fn();
const bulkApproveRegistrations = vi.fn();
const updateRegistration = vi.fn();
const rejectRegistration = vi.fn();

const MESSAGES = {
  common: {
    ...en.common,
    reserve: "On call",
    notReserve: "Not on call",
    reserveHint: "Plays as usual, and is fine being called in"
  },
  adminTournament: en.adminTournament,
  kit: en.kit,
  kitAudit: en.kitAudit,
  kitTable: en.kitTable,
  ...kitMessages,
  registrationsAdmin: en.registrationsAdmin,
  registrationOrganizer: en.registrationOrganizer,
  rosterShape: en.rosterShape
};

vi.mock("@/services/balancer-admin.service", () => ({
  default: {
    listRegistrations: (...args: unknown[]) => listRegistrations(...args),
    getRegistrationForm: (...args: unknown[]) => getRegistrationForm(...args),
    listStatusCatalog: (...args: unknown[]) => listStatusCatalog(...args),
    createManualRegistration: vi.fn(),
    updateRegistration: (...args: unknown[]) => updateRegistration(...args),
    approveRegistration: vi.fn(),
    rejectRegistration: (...args: unknown[]) => rejectRegistration(...args),
    withdrawRegistration: vi.fn(),
    restoreRegistration: vi.fn(),
    deleteRegistration: vi.fn(),
    bulkApproveRegistrations: (...args: unknown[]) => bulkApproveRegistrations(...args),
    bulkSetBalancerStatus: vi.fn(),
    setBalancerStatus: vi.fn(),
    checkInRegistration: vi.fn(),
    bulkAddToBalancer: vi.fn()
  }
}));
vi.mock("@/services/admin.service", () => ({
  default: { getTournament: async () => ({ id: 80, workspace_id: 1, discipline: "lol" }) }
}));
vi.mock("@/services/discipline.service", async () => {
  const { disciplineServiceMock } = await import("@/test/discipline-metadata");
  return {
    default: {
      ...disciplineServiceMock.default,
      metadata: (axis: unknown, code: string) => {
        metadata(axis, code);
        return disciplineServiceMock.default.metadata(axis, code);
      }
    }
  };
});
vi.mock("@/services/registration.service", () => ({
  default: { getForm: vi.fn().mockResolvedValue(null) }
}));

// The chips are URL-backed now, so the router mock has to actually move the
// location and re-render — a `vi.fn()` that swallows the write would make every
// filter assertion pass against a component that never saw the new value.
let currentSearch = "";
let rerender: (() => void) | null = null;
const replace = vi.fn((url: string) => window.history.replaceState(null, "", url));

// Next re-renders `useSearchParams` from a native History API write as well.
const nativeReplaceState = window.history.replaceState.bind(window.history);
window.history.replaceState = (data, unused, url) => {
  nativeReplaceState(data, unused, url);
  currentSearch = window.location.search;
  rerender?.();
};

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(currentSearch),
  usePathname: () => "/admin/tournaments/80/registration/entries",
  useRouter: () => ({ replace, push: replace })
}));
vi.mock("@/stores/workspace.store", () => ({
  useWorkspaceStore: (selector: (state: { currentWorkspaceId: number }) => unknown) =>
    selector({ currentWorkspaceId: 1 })
}));
// The toolbar and the kebab are permission-gated now; this suite is about what
// the table renders for a viewer who holds them, not about the gate itself.
let denied: string | null = null;
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ canAccessPermission: (permission: string) => permission !== denied })
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() }
}));

function statusMeta(
  value: string,
  scope: "registration" | "balancer",
  excludesFromBalancer = false,
  excludesFromReady = false
) {
  return {
    value,
    scope,
    is_builtin: true,
    kind: "builtin",
    is_override: false,
    can_edit: false,
    can_delete: false,
    can_reset: false,
    icon_slug: null,
    icon_color: null,
    name: value,
    description: null,
    excludes_from_balancer: excludesFromBalancer,
    excludes_from_ready: excludesFromReady
  };
}

function registration(id: number, overrides: Partial<AdminRegistration> = {}): AdminRegistration {
  const status = overrides.status ?? "approved";
  const balancerStatus = overrides.balancer_status ?? "ready";
  return {
    id,
    entry_id: id + 1000,
    registration_node_id: 7,
    tournament_id: 80,
    workspace_id: 1,
    user_id: id,
    display_name: `Player ${id}`,
    primary_handle: `Player${id}#1234`,
    best_rank: null,
    roles: [],
    answers: { identity_battlenet: [`Player${id}#1234`], stream_pov: false },
    form_version_id: 3,
    form_version_stale: false,
    admin_notes: null,
    status,
    status_meta: statusMeta(status, "registration"),
    balancer_status: balancerStatus,
    balancer_status_meta: statusMeta(
      balancerStatus,
      "balancer",
      balancerStatus === "not_in_balancer" || balancerStatus === "excluded"
    ),
    checked_in: false,
    profiles_open: true,
    // The server resolves admission; nothing here re-derives it. `unknown()` is
    // what the read sends for a registration outside a resolved batch, and it
    // leaves the reason tally empty — this suite is about the toolbar.
    admission: {
      decision: "not_admitted",
      requirements: [],
      blockers: [],
      overridden: [],
      checked_in: false,
      ready: false
    },
    source: "manual",
    submitted_at: "2026-07-30T17:00:00Z",
    reviewed_at: null,
    ...overrides
  } as AdminRegistration;
}

const POOL = [
  registration(1, { status: "pending", balancer_status: "not_in_balancer" }),
  ...Array.from({ length: 24 }, (_unused, index) => registration(index + 2))
];

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

function Harness() {
  const [, force] = useState(0);
  // Published from an effect, not during render: writing a module-scope binding
  // while rendering is a side effect the react-compiler rules reject.
  useEffect(() => {
    rerender = () => force((value) => value + 1);
  }, []);
  return <RegistrationsTable tournamentId={80} registrationNodeId={7} />;
}

const mounted: Root[] = [];

async function mount(search = "") {
  currentSearch = search;
  window.history.replaceState(null, "", `/admin/tournaments/80/registration/entries${search}`);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const root = createRoot(container);
  mounted.push(root);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={MESSAGES}>
        <QueryClientProvider client={client}>
          {/* Each row's "Change history" action opens the shared audit drawer,
              which the admin layout mounts in the real app. */}
          <AuditTrailProvider>
            <Harness />
          </AuditTrailProvider>
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  // React Query resolves through both microtasks and timers before committing.
  for (let turn = 0; turn < 5; turn += 1) {
    await act(async () => {
      await tick();
    });
  }
  return container;
}

function click(node: Element | null | undefined) {
  if (!node) throw new Error("Expected a clickable node");
  return act(async () => {
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();
  });
}

/** An item of the open menu; a second level replaces the root items in place. */
function menuItem(role: "menuitem" | "menuitemradio", label: string): Element | undefined {
  return [...document.querySelectorAll(`[role='${role}']`)].find((node) =>
    (node.textContent ?? "").trim().startsWith(label)
  );
}

// An open Radix menu puts `pointer-events: none` on the body; left behind, it
// swallows the next test's first click.
afterEach(async () => {
  await act(async () => {
    for (const root of mounted.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
  document.body.style.pointerEvents = "";
});

beforeEach(() => {
  // The table syncs filters, sort and paging into the URL, and jsdom keeps one
  // location per file — a leftover `?status=pending` would filter the next test.
  window.history.replaceState(null, "", "/admin/tournaments/80/registration/entries");
  currentSearch = "";
  rerender = null;
  replace.mockClear();
  listRegistrations.mockReset().mockResolvedValue(POOL);
  getRegistrationForm.mockReset().mockResolvedValue({ require_open_profile: false });
  listStatusCatalog.mockReset().mockResolvedValue([]);
  bulkApproveRegistrations.mockReset().mockResolvedValue({ approved: 1, skipped: 0 });
  updateRegistration.mockReset().mockResolvedValue(registration(1, { status: "pending" }));
  vi.mocked(notify.success).mockClear();
});

describe("RegistrationsTable toolbar", () => {
  it("keeps the counts out of the header row: the total at the table's foot", async () => {
    const scope = await mount();
    const headerText = scope.querySelector("thead")?.textContent ?? "";
    const total = [...scope.querySelectorAll("div")].find((node) => node.textContent === "25 registrations");

    expect(headerText).not.toContain("25");
    expect(scope.textContent).toContain("1 pending");
    // Unfiltered: a single total, not a redundant "25/25".
    expect(scope.textContent).not.toContain("25/25");
    // Under the table, not one of its rows.
    expect(total).toBeDefined();
    expect(total?.closest("table")).toBeNull();
    const table = scope.querySelector("table");
    expect(table && total ? table.compareDocumentPosition(total) & Node.DOCUMENT_POSITION_FOLLOWING : 0).toBeTruthy();
  });

  it("links to the ranks of the same registration node, for whoever may open that tab", async () => {
    const link = (scope: Element) =>
      scope.querySelector('a[href^="/admin/tournaments/80/registration/rank-autofill?node="]');
    expect(link(await mount())?.textContent).toBe("Ranks");

    denied = "team.read";
    try {
      expect(link(await mount())).toBeNull();
    } finally {
      denied = null;
    }
  });

  it("fetches the whole pool once, so the pending count survives filtering", async () => {
    await mount();

    expect(listRegistrations).toHaveBeenCalledTimes(1);
    expect(listRegistrations).toHaveBeenLastCalledWith(80, 7, { include_deleted: false });
  });

  it("turns the pending count into the pending filter, in the URL", async () => {
    const scope = await mount();
    const chip = [...scope.querySelectorAll("button")].find((node) =>
      node.textContent?.includes("1 pending")
    );

    await click(chip);

    // Filtering no longer costs a request: the pool is already in memory.
    expect(listRegistrations).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(window.location.search).get("status")).toBe("pending");
    // 1 pending row of 25 — the other 24 are approved.
    expect(scope.querySelectorAll("tbody tr[data-row-id]").length).toBe(1);
  });

  it("lists withdrawn registrations alongside the rest", async () => {
    listRegistrations.mockResolvedValue([
      registration(1),
      registration(2, { status: "withdrawn" })
    ]);

    const scope = await mount();
    expect(scope.querySelectorAll("tbody tr[data-row-id]").length).toBe(2);
  });

  it("keeps the pending row selectable and the approved rows not", async () => {
    const scope = await mount();
    const rowCheckboxes = [...scope.querySelectorAll("tbody [role='checkbox']")];

    expect(rowCheckboxes.length).toBe(1);
  });

  it("puts every row action behind one kebab menu", async () => {
    const scope = await mount();
    const trigger = scope.querySelector("[aria-label='Actions for Player1#1234']");

    await click(trigger);

    const menu = document.body.textContent ?? "";
    expect(menu).toContain("Approve");
    expect(menu).toContain("Reject");
    expect(menu).toContain("Delete");
  });

  it("asks for a reason before it rejects, and sends the one given", async () => {
    // The page lists node 7; the row says which node its entry is in.
    listRegistrations.mockResolvedValue([registration(1, { status: "pending", registration_node_id: 9 })]);
    rejectRegistration.mockReset().mockResolvedValue(registration(1, { status: "rejected" }));
    const scope = await mount();
    await click(scope.querySelector("[aria-label='Actions for Player1#1234']"));
    await click(menuItem("menuitem", "Reject"));

    const dialog = document.querySelector("[role='alertdialog']");
    expect(rejectRegistration).not.toHaveBeenCalled();
    const input = dialog?.querySelector("input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, " No rank ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(
      [...(dialog?.querySelectorAll("button") ?? [])].find(
        (node) => node.textContent?.trim() === en.registrationsAdmin.table.rejectConfirm
      )
    );

    expect(rejectRegistration).toHaveBeenCalledWith(1, 9, "No rank");
    expect(document.querySelector("[role='alertdialog'][data-state='open']")).toBeNull();
  });

  it("offers the shared column picker instead of its own", async () => {
    const scope = await mount();
    // The table's own "View" menu: columns and grouping live behind it.
    const view = [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === "View");

    await click(view);
    await click(menuItem("menuitem", "Columns"));

    expect(document.body.textContent).toContain("Reset to defaults");
  });

  it("groups the page into labelled sections on demand", async () => {
    const scope = await mount();
    const view = [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === "View");

    await click(view);
    await click(menuItem("menuitem", "Group registrations"));
    await click(menuItem("menuitemradio", "Group by check-in"));

    // Both buckets: the pool has no checked-in rows, so one section holds all 25.
    // A section header is a body row without a row id, its row count after the label.
    const sectionHeaders = [...scope.querySelectorAll("tbody tr:not([data-row-id])")].map(
      (node) => node.textContent ?? ""
    );
    expect(sectionHeaders.some((text) => text.endsWith("25"))).toBe(true);
  });
});

describe("RegistrationsTable without a questionnaire", () => {
  it("opens the manual-create form in the tournament's own game, never an invented one", async () => {
    const scope = await mount();
    const create = [...scope.querySelectorAll("button")].find((node) => node.textContent?.includes("Create"));
    await click(create);
    for (let turn = 0; turn < 4; turn += 1) {
      await act(async () => {
        await tick();
      });
    }

    // The form's owner scope is the opened tournament's workspace and game (League here), not `0`/`""`.
    expect(metadata).toHaveBeenCalledWith(1, "lol");
    expect(metadata).not.toHaveBeenCalledWith(0, "");
    expect(document.body.textContent).not.toContain(en.common.roleOntology.loadError);
  });
});

describe("RegistrationsTable reserves", () => {
  const RESERVE_POOL = [
    registration(1, { answers: { reserve: true } }),
    registration(2, { answers: { reserve: false } })
  ];

  it("marks the players who agreed to cover, and only them", async () => {
    listRegistrations.mockResolvedValue(RESERVE_POOL);
    const scope = await mount();

    expect(scope.querySelector("tbody tr[data-row-id='1']")?.textContent).toContain("On call");
    expect(scope.querySelector("tbody tr[data-row-id='2']")?.textContent).not.toContain("On call");
  });

  it("narrows the table to the reserves through the inclusion param", async () => {
    listRegistrations.mockResolvedValue(RESERVE_POOL);
    const scope = await mount();

    await click(scope.querySelector("[aria-label='Add filter']"));
    const participation = [...document.querySelectorAll("[cmdk-item]")].find((node) =>
      node.textContent?.includes("Participation")
    );
    await click(participation);
    // "Not on call" is the other option and does not match this capitalisation.
    const reserveOption = [...document.querySelectorAll("[cmdk-item]")].find((node) =>
      node.textContent?.includes("On call")
    );
    await click(reserveOption);

    // Same param the pool split rides, a different axis on it.
    expect(new URLSearchParams(window.location.search).get("inclusion")).toBe("reserve");
    expect(scope.querySelectorAll("tbody tr[data-row-id]").length).toBe(1);
  });
});

describe("RegistrationsTable bulk approve", () => {
  it("undoes the batch from the toast action", async () => {
    const scope = await mount();
    await click(scope.querySelector("tbody [role='checkbox']"));
    const approveButton = [...document.querySelectorAll("button")].find((node) =>
      node.textContent?.includes("Approve 1")
    );

    await click(approveButton);

    const toast = vi
      .mocked(notify.success)
      .mock.calls.find(([message]) => message.includes("approved"));
    const action = toast?.[1]?.action as unknown as
      | { label: string; onClick: () => void }
      | undefined;
    expect(action?.label).toBe("Undo");

    await act(async () => {
      action?.onClick();
      await tick();
    });

    expect(updateRegistration).toHaveBeenCalledWith(1, 7, { status: "pending" });
    expect(vi.mocked(notify.success).mock.calls.at(-1)?.[0]).toBe("Approval undone");
  });
});
