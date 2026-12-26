import { describe, expect, it } from "vitest";

import type { FormField, RolesParams } from "@/types/forms.types";
import type { RoleInput } from "@/types/registration.types";
import type { SocialAccount } from "@/types/user.types";

import { carriedHandles, carriedRoles } from "./carriedAnswers";
import { rolesParams } from "./fields/RolesField";

const CODES = ["tank", "damage", "support"];
const CATALOG = { tank: [{ slug: "main", label: "Main" }] };
const MAIN_AND_FALLBACK: RoleInput[] = [
  { role: "tank", is_primary: true, subrole: "main", top_heroes: ["rein"] },
  { role: "damage", is_primary: false }
];
const FLEX: RoleInput[] = CODES.map((role) => ({ role, is_primary: true }));

/** The priorities the matrix opens with, in role order. */
function priorities(value: RoleInput[], params: Partial<RolesParams>): string[] {
  const full = rolesParams({ key: "roles", kind: "builtin", params } as unknown as FormField);
  const selections = carriedRoles(CODES, value, full, CATALOG);
  return CODES.map((code) => selections[code].priority);
}

describe("carriedRoles", () => {
  it("keeps a choice the mode can show", () => {
    expect(priorities(MAIN_AND_FALLBACK, {})).toEqual(["main", "fallback", "off"]);
    expect(priorities(FLEX, {})).toEqual(["main", "main", "main"]);
    expect(priorities(FLEX, { flex_mode: "all_roles" })).toEqual(["main", "main", "main"]);
  });

  it("fits any other choice to the mode, naming no main role the player did not", () => {
    expect(priorities(MAIN_AND_FALLBACK, { flex_mode: "all_roles" })).toEqual(["main", "fallback", "fallback"]);
    expect(priorities(MAIN_AND_FALLBACK, { flex_mode: "forced" })).toEqual(["main", "main", "main"]);
    expect(priorities(FLEX, { flex_allowed: false })).toEqual(["fallback", "fallback", "fallback"]);
    expect(priorities(FLEX.slice(0, 2), {})).toEqual(["fallback", "fallback", "off"]);
    expect(priorities(MAIN_AND_FALLBACK, { max_roles: 1 })).toEqual(["main", "off", "off"]);
    expect(priorities(FLEX, { max_roles: 1 })).toEqual(["off", "off", "off"]);
  });

  it("drops a specialization the matrix does not offer and keeps the heroes", () => {
    const params = rolesParams({ key: "roles", kind: "builtin", params: {} } as unknown as FormField);
    expect(carriedRoles(CODES, MAIN_AND_FALLBACK, params, CATALOG).tank.subrole).toBe("main");
    expect(carriedRoles(CODES, MAIN_AND_FALLBACK, params, {}).tank).toEqual({
      priority: "main",
      subrole: "",
      topHeroes: ["rein"]
    });
  });
});

describe("carriedHandles", () => {
  const FIELD = { key: "identity_battlenet", kind: "builtin", params: {} } as unknown as FormField;
  const account = (username: string, is_verified = true) =>
    ({ provider: "battlenet", username, is_verified }) as SocialAccount;
  const carry = (accounts: SocialAccount[], previous: string[], field = FIELD) =>
    carriedHandles(field, "battlenet", accounts, previous);

  it("replaces the old name of a renamed account and keeps the extras", () => {
    expect(carry([account("New#1")], ["Old#1", "Smurf#1"])).toEqual(["New#1", "Smurf#1"]);
    // Signed up under the old name again since, it is on the profile unproven.
    expect(carry([account("New#1"), account("Old#1", false)], ["Old#1"])).toEqual(["New#1"]);
  });

  it("swaps the main when the linked account was an extra", () => {
    expect(carry([account("Smurf#1")], ["Main#1", "smurf # 1"])).toEqual(["Smurf#1", "Main#1"]);
  });

  it("keeps another verified account of the player that the server left first", () => {
    expect(carry([account("New#1"), account("Second#1")], ["Second#1"])).toEqual(["New#1", "Second#1"]);
  });

  it("stays within the form's count, and as it was with nothing linked", () => {
    const one = { ...FIELD, params: { max_count: 1 } } as FormField;
    expect(carry([account("New#1")], ["Old#1", "Smurf#1"], one)).toEqual(["New#1"]);
    expect(carry([], ["Main#1", "Smurf#1"])).toEqual(["Main#1", "Smurf#1"]);
  });
});
