import type { Narrow, Schema } from "@/types/api";

export type TokenPair = Schema<"identity.Token">;

type AccountSessionStatus = "active" | "revoked" | "expired";

export type AccountSession = Narrow<
  Schema<"identity.SessionRead">,
  { status: AccountSessionStatus }
>;

export type AccountApiKey = Schema<"identity.ApiKeyRead">;

/**
 * Create payload for a workspace-scoped API key.
 *
 * `scopes` are RBAC permission names (`"team.create"`, `"admin.*"`) — the same
 * vocabulary the backend catalog uses, intersected server-side with what the
 * caller actually holds. An empty list is accepted and produces a key that
 * authenticates but passes no permission check.
 */
export type AccountApiKeyCreateInput = Schema<"identity.ApiKeyCreate">;

export type AccountApiKeyCreateResponse = Schema<"identity.ApiKeyCreateResponse">;

/**
 * The three enforcement scopes a metered call is subject to. A principal is
 * charged against its own scope (`key` for an API key, `session` for a signed-in
 * member) *and* against the workspace pool the whole tenant shares, so a 429
 * always names which of the two refused.
 */
export type QuotaScope = "workspace" | "key" | "session";

/** The five dimensions, in the order every quota table declares them. */
export const QUOTA_DIMENSIONS = [
  "requests_per_minute",
  "heavy_per_day",
  "concurrent_heavy",
  "max_upload_bytes",
  "max_items_per_request"
] as const;

export type QuotaDimension = (typeof QUOTA_DIMENSIONS)[number];

/**
 * One scope's effective ceilings next to what is already spent. A `null` limit
 * is unlimited, not zero; `*_reset_in` is seconds until the counter's window
 * rolls over, and is `null` when nothing is counted yet.
 */
export type QuotaScopeUsage = Schema<"identity.QuotaScopeUsage">;

export type QuotaUsage = Schema<"identity.QuotaUsageRead">;

/**
 * An override write. An absent or `null` dimension means *inherit* — from the
 * workspace override, then from the plan — never zero, which would block the
 * operation outright. An all-`null` payload deletes the override row.
 */
export type QuotaLimitsPayload = Schema<"identity.QuotaLimitsWrite">;

/**
 * What is stored for one scope, and the ceiling a write must stay under.
 *
 * `QuotaScopeUsage` carries the *effective* number, which cannot tell "the plan
 * grants 600" apart from "someone wrote 600 here" — so an editor seeded from it
 * would turn a glance into a permanent override, and an editor seeded from
 * nothing deletes the row on its first save.
 *
 * `inherited` is the same bound the server enforces for this scope: a value
 * above it is a raise, and a raise is superuser-only.
 */
export type QuotaScopePolicy = Schema<"identity.QuotaScopePolicy">;

export type AuthUser = Schema<"identity.AuthUser">;

export type LinkedPlayer = Schema<"identity.LinkedPlayer">;

export type OAuthProviderName = "discord" | "twitch" | "battlenet" | "riot" | "steam";

export type OAuthProviderAvailability = Narrow<
  Schema<"identity.OAuthProviderAvailability">,
  { provider: OAuthProviderName }
>;
