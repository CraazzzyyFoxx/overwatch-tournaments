// The entry's own sections have their suite in the registrations table. Pinned here: a sub-role the player is seen
// playing fills the gap in a declared role, and never speaks over the one on the registration.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { RoleRef } from "@/lib/roster/role-ref";
import { OW_METADATA } from "@/test/discipline-metadata";
import type { AdminRegistration } from "@/types/balancer-admin.types";
import type { SubRolesByRole } from "@/types/user.types";

import RegistrationInspectorBody from "./RegistrationInspectorBody";

vi.mock("@/components/registration/RegistrationNotesPanel", () => ({ RegistrationNotesPanel: () => null }));

function render(role: RoleRef, playedSubRoles?: SubRolesByRole) {
  const registration = {
    id: 5,
    tournament_id: 80,
    user_id: 50,
    roles: [{ role, priority: 0, is_primary: true, is_declared_active: true, rank_value: null }],
    answers: {},
    balancer_status: "ready",
    admission: { decision: "admitted", requirements: [], blockers: [], overridden: [], checked_in: false, ready: true },
    submitted_at: "2026-07-30T17:00:00Z"
  } as unknown as AdminRegistration;
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <QueryClientProvider client={new QueryClient()}>
        <RegistrationInspectorBody
          registration={registration}
          discipline="overwatch"
          ontology={OW_METADATA}
          divisionGrid={{ tiers: [] }}
          schemaFields={[]}
          schemaKnown
          canWriteNotes={false}
          canModerateNotes={false}
          playedSubRoles={playedSubRoles}
          t={Object.assign((key: string) => key, { has: () => false })}
        />
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
}

describe("RegistrationInspectorBody sub-role", () => {
  const damage: RoleRef = { dimension: "player_role", role: "damage" };

  it("shows the played sub-role beside a role registered without one, and nothing when there is none", () => {
    expect(render(damage, { damage: "hitscan" })).toContain("· Hitscan");
    expect(render(damage, { support: "main_heal" })).toBe(render(damage));
    expect(render(damage)).not.toContain("Hitscan");
  });

  it("keeps the sub-role on the registration", () => {
    const html = render({ ...damage, role: "damage_projectile", parent: "damage" }, { damage: "hitscan" });
    expect(html).toContain("Projectile");
    expect(html).not.toContain("Hitscan");
  });
});
