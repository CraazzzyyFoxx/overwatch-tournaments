// @vitest-environment happy-dom
//
// The player's card beside the teams. Pinned here: it says where the balance on screen has the player, in all four
// answers; an entry without a linked account says so instead of asking the server for a career; and an excluded player
// is offered no way back but the balancer status (a one-click include would skip the status that excluded them).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { OW_METADATA } from "@/test/discipline-metadata";
import type { AdminRegistration, BalancerPlayerRecord, InternalBalancePayload } from "@/types/balancer-admin.types";
import type { SubRolesByRole } from "@/types/user.types";

import { BalancerPlayerInspector } from "./BalancerPlayerInspector";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cardQuery = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useDraftData", () => ({ useDraftPlayerCardQuery: cardQuery }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ canAccessPermission: () => true }) }));
vi.mock("@/services/registration.service", () => ({ default: { getForm: async () => null } }));
vi.mock("@/components/balancer/registrations/_hooks/useCareerSignals", () => ({
  useCareerSignals: () => ({ byUser: new Map(), unavailable: true })
}));
const playedSubRoles = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/usePlayerSubRoles", () => ({ usePlayerSubRoles: playedSubRoles }));
// The entry's own sections have their suite in the registrations table; the slot between them and what they are given is ours.
const bodyProps = vi.hoisted(() => vi.fn());
vi.mock("@/components/balancer/registrations/_components/RegistrationInspectorBody", () => ({
  default: (props: { afterRoles?: ReactNode; playedSubRoles?: SubRolesByRole }) => {
    bodyProps(props);
    return props.afterRoles;
  }
}));

const REGISTRATION = {
  id: 5,
  tournament_id: 80,
  workspace_id: 1,
  user_id: 50,
  balancer_status: "ready"
} as AdminRegistration;

const PLAYER = { id: 5, identity: "Mango#25540", is_in_pool: true } as BalancerPlayerRecord;

const seat = (uuid: string) => ({ uuid, name: `P${uuid}`, assigned_rating: 1000, role_preferences: [] });
const balance = (damage: string[], bench: string[] = []) =>
  ({
    teams: [{ id: 3, name: "Lynx#19351", roster: { tank: [], damage: damage.map(seat), support: [] } }],
    benched_players: bench.map(seat)
  }) as unknown as InternalBalancePayload;

let root: Root;
async function mount(props: Partial<ComponentProps<typeof BalancerPlayerInspector>> = {}) {
  window.matchMedia = (() => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })) as unknown as typeof window.matchMedia;
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <BalancerPlayerInspector
            registration={REGISTRATION}
            state={{ player: PLAYER, issues: [] }}
            payload={null}
            poolUserIds={[50]}
            discipline="overwatch"
            ontology={OW_METADATA}
            divisionGrid={{ tiers: [] }}
            actionsDisabled={false}
            onClose={() => {}}
            onEdit={() => {}}
            onSetPoolMembership={() => {}}
            onSetBalancerStatus={() => {}}
            {...props}
          />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  return container;
}

beforeEach(() => {
  playedSubRoles.mockReturnValue(new Map());
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  cardQuery.mockReset();
  playedSubRoles.mockReset();
  bodyProps.mockReset();
});

describe("BalancerPlayerInspector", () => {
  it.each([
    ["in a team, by its number, captain and role", balance(["5"]), true, "Team #3 Lynx · Damage"],
    ["among the spare", balance(["6"], ["5"]), true, "Spare: didn't fit a team"],
    ["in a pool the balance was not built from", balance(["6"]), true, "In the pool, not in this balance"],
    ["excluded from the pool", balance(["6"]), false, "Excluded from the pool"],
    ["in the pool, before any balance", null, true, "In the pool"]
  ])("places the player: %s", async (_case, payload, isInPool, placement) => {
    cardQuery.mockReturnValue({ isPending: true });
    const scope = await mount({ payload, state: { player: { ...PLAYER, is_in_pool: isInPool }, issues: [] } });

    expect(scope.querySelector("h2")?.textContent).toBe("Mango#25540");
    expect(scope.querySelector("h2 + p")?.textContent).toBe(placement);
  });

  it("asks for the career of the linked account, and says when there is none", async () => {
    cardQuery.mockReturnValue({ isPending: true });
    const linked = await mount();
    expect(cardQuery).toHaveBeenLastCalledWith(50, "overwatch");
    expect(linked.textContent).not.toContain("No account on the platform");
    await act(async () => root.unmount());

    const scope = await mount({ registration: { ...REGISTRATION, user_id: null } });
    expect(cardQuery).toHaveBeenLastCalledWith(null, "overwatch");
    expect(scope.textContent).toContain("No account on the platform");
  });

  it("reads the played sub-roles of the whole pool, and hands the entry its own player's", async () => {
    cardQuery.mockReturnValue({ isPending: true });
    playedSubRoles.mockReturnValue(
      new Map([
        [50, { damage: "hitscan" }],
        [51, { support: "main_heal" }]
      ])
    );
    await mount({ poolUserIds: [50, 51] });
    expect(playedSubRoles).toHaveBeenLastCalledWith([50, 51], "overwatch");
    expect(bodyProps.mock.lastCall?.[0].playedSubRoles).toEqual({ damage: "hitscan" });
    await act(async () => root.unmount());

    await mount({ registration: { ...REGISTRATION, user_id: null } });
    expect(bodyProps.mock.lastCall?.[0].playedSubRoles).toBeUndefined();
  });

  it("excludes a pooled player, and offers an excluded one no include", async () => {
    cardQuery.mockReturnValue({ isPending: true });
    const onSetPoolMembership = vi.fn();
    const exclude = (scope: Element) => scope.querySelector<HTMLButtonElement>("[aria-label^='Exclude']");
    const pooled = await mount({ onSetPoolMembership });
    await act(async () => exclude(pooled)?.click());
    expect(onSetPoolMembership).toHaveBeenCalledWith(5, false);
    await act(async () => root.unmount());

    const excluded = await mount({ state: { player: { ...PLAYER, is_in_pool: false }, issues: [] } });
    expect(exclude(excluded)).toBeNull();
    expect(excluded.innerHTML).not.toMatch(/aria-label="Include/);
  });
});
