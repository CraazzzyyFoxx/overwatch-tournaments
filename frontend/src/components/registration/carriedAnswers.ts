import { identityMaxCount } from "@/lib/forms/builtin-keys";
import { getSubroleOptions } from "@/lib/roster/roles";
import { normalizeSocialHandle } from "@/lib/social/providers";
import type { FormField, RolesParams } from "@/types/forms.types";
import type { RoleInput, SubroleCatalog } from "@/types/registration.types";
import type { SocialAccount, SocialProvider } from "@/types/user.types";

import { roleFlexMode } from "./fields/RolesField";
import { toRoleSelections, type RoleCode, type RoleSelections } from "./types";

/**
 * The roles of the player's last entry, in a state THIS form's matrix can show.
 *
 * The server already cut what the form refuses; what is left is the mode. A priority the mode has no place for
 * becomes the one it starts from, and a specialization the matrix does not offer is dropped.
 */
export function carriedRoles(
  roleCodes: readonly RoleCode[],
  value: readonly RoleInput[],
  params: RolesParams,
  subroleCatalog: SubroleCatalog | undefined
): RoleSelections {
  const selections = toRoleSelections(roleCodes, value);
  const mode = roleFlexMode(params);
  const limit = params.max_roles ?? roleCodes.length;
  const taken = roleCodes.filter((code) => selections[code].priority !== "off").length;
  const mains = roleCodes.filter((code) => selections[code].priority === "main").length;
  const keepsMain = mains === 1 || (mains === roleCodes.length && mode !== "off" && limit >= mains);

  for (const code of roleCodes) {
    const { priority, subrole, topHeroes } = selections[code];
    let next = priority;
    // Flex where there is none: which role is THE main one is the player's to say.
    if (next === "main" && !keepsMain) next = "fallback";
    if (next === "fallback" && taken > limit) next = "off";
    if (next === "off" && mode === "all_roles") next = "fallback";
    if (mode === "forced") next = "main";
    const offered = getSubroleOptions(subroleCatalog, params.subroles, code).some((option) => option.slug === subrole);
    selections[code] = { priority: next, subrole: offered ? subrole : "", topHeroes };
  }
  return selections;
}

/**
 * The handles of the player's last entry behind the account linked now.
 *
 * A former main that is not a verified account of theirs any more is the linked account's old name, so it does not
 * come back as an extra. When the linked account was one of the extras, the two only swap.
 */
export function carriedHandles(
  field: FormField,
  provider: SocialProvider,
  accounts: readonly SocialAccount[],
  previous: readonly string[]
): string[] {
  const own = accounts.filter((account) => account.provider === provider);
  const linked = own[0]?.username;
  if (!linked) return [...previous];

  const normalized = (handle: string) => normalizeSocialHandle(provider, handle);
  const [main, ...extras] = previous;
  const keepsMain =
    previous.some((handle) => normalized(handle) === normalized(linked)) ||
    own.some((account) => account.is_verified && normalized(account.username) === normalized(main));
  const others = (keepsMain ? previous : extras).filter((handle) => normalized(handle) !== normalized(linked));
  return [linked, ...others].slice(0, identityMaxCount(provider, field.params));
}
