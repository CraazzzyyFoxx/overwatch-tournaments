import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import { disciplineQueryKeys } from "@/lib/site/discipline-query-keys";
import { OW_METADATA } from "@/test/discipline-metadata";
import type { SubRolesByRole, UserProfile } from "@/types/user.types";
import OverviewRoleSplit from "./OverviewRoleSplit";

vi.mock("@/components/DivisionIcon", () => ({ default: () => null }));

const profile = {
  maps_total: 40,
  tournaments_count: 3,
  roles: [
    { role: { dimension: "player_role", role: "damage_hitscan", parent: "damage" }, maps: 10, maps_won: 6, tournaments: 1, division: 5 },
    { role: { dimension: "player_role", role: "damage_projectile", parent: "damage" }, maps: 20, maps_won: 4, tournaments: 1, division: 5 },
    { role: { dimension: "player_role", role: "tank" }, maps: 5, maps_won: 5, tournaments: 2, division: 5 },
    { role: null, maps: 10, maps_won: 5, tournaments: 1, division: 5 }
  ]
} as UserProfile;

const AXIS = 7;

function render(subRoles?: SubRolesByRole) {
  const client = new QueryClient();
  // Only the viewed workspace's axis is seeded: names and hues found here were read on that axis, not the global one.
  client.setQueryData(disciplineQueryKeys.metadata(AXIS, "overwatch"), { ...OW_METADATA, workspace_id: AXIS });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages}>
        <OverviewRoleSplit
          profile={profile}
          discipline="overwatch"
          axis={AXIS}
          characters={[]}
          subRoles={subRoles}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

describe("profile role split", () => {
  it("includes every leaf and unassigned maps in parent totals and pool shares", () => {
    const html = render();
    expect(html).toContain("10–20");
    expect(html).toContain("33.3%");
    expect(html).toContain("75% of pool");
    expect(html).toContain("5–5");
    expect(html).toContain("25% of pool");
  });

  it("names and paints roles from the game's ontology, in its declared order, unassigned last", () => {
    const html = render();
    // Tank (sort order 1) before Damage (2), the unassigned Flex bucket last.
    expect(html.indexOf("Tank")).toBeLessThan(html.indexOf("Damage"));
    expect(html.indexOf("Damage")).toBeLessThan(html.lastIndexOf("Flex"));
    expect(html).toContain("#0ea5e9");
    expect(html).not.toContain("--aqt-tank");
  });

  it("names the played sub-role once, in its role's row, and nothing without one", () => {
    const html = render({ damage: "projectile" });
    expect(html.split("Projectile")).toHaveLength(2);
    // Inside the damage row: after that role's name, before its own record.
    expect(html.indexOf("Projectile")).toBeGreaterThan(html.lastIndexOf("Damage"));
    expect(html.indexOf("Projectile")).toBeLessThan(html.indexOf("10–20"));
    expect(render()).not.toContain("Projectile");
  });
});
