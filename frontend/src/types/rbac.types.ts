import type { Narrow, Schema } from "@/types/api";

export type RbacPermission = Schema<"identity.PermissionRead">;

export type RbacRole = Schema<"identity.RoleRead">;

export type RbacRoleDetail = Schema<"identity.RoleWithPermissions">;

export type AuthAdminUser = Schema<"identity.AuthUserListRead">;

/**
 * A `GET /rbac/users` search hit. Scoped to a workspace, a caller without the
 * global `auth_user.read` grant gets only `id`, `username` and `avatar_url`
 * (at most 20, search ≥ 3 characters); every other field may be absent.
 */
export type AuthUserLookup = Pick<AuthAdminUser, "id" | "username" | "avatar_url"> &
  Partial<AuthAdminUser>;

export type AuthAdminUserDetail = Schema<"identity.AuthUserDetailRead">;

export type AssignRolePayload = Schema<"identity.UserRoleAssign">;

export type AssignLinkedPlayerPayload = Schema<"identity.PlayerLinkRequest">;

export type UpsertRolePayload = Schema<"identity.RoleCreate">;

export type OAuthProvider = Schema<"identity.OAuthProvider">;

export type OAuthConnectionAdmin = Schema<"identity.OAuthConnectionAdminRead">;

export type AdminSessionStatus = "active" | "revoked" | "expired";

export type AdminAuthSession = Narrow<
  Schema<"identity.AdminSessionRead">,
  { status: AdminSessionStatus }
>;
