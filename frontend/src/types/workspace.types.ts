import type { Narrow, Schema } from "@/types/api";

/** A tier as a grid editor or a built-in fallback grid holds it: a saved one has every field. */
export type DivisionTier = Pick<Schema<"tournament.DivisionGridTierRead">, "number" | "name" | "rank_min" | "icon_url"> &
  Partial<Schema<"tournament.DivisionGridTierRead">>;

export interface DivisionGrid {
  tiers: DivisionTier[];
}

export type DivisionGridVersion = Omit<Schema<"tournament.DivisionGridVersionRead">, "discipline" | "tiers"> & {
  /** The owning grid's game; served by the grid-version endpoints, absent on embedded reads. */
  discipline?: string | null;
  /** The embedded reads of the other services leave the native ranks out. */
  tiers: DivisionTier[];
};

export type DivisionGridEntity = Schema<"tournament.DivisionGridRead">;

export type DivisionGridMappingRule = Schema<"tournament.DivisionGridMappingRuleWrite">;

export interface DivisionGridMarketplaceWorkspace {
  id: number;
  slug: string;
  name: string;
  grids_count: number;
  versions_count: number;
}

interface DivisionGridMarketplaceVersion {
  id: number;
  version: number;
  label: string;
  status: string;
  tiers_count: number;
  preview_icon_urls: string[];
}

export interface DivisionGridMarketplaceGrid {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  versions_count: number;
  tiers_count: number;
  preview_icon_urls: string[];
  versions: DivisionGridMarketplaceVersion[];
}

export type DivisionGridMarketplaceImportRequest = Required<Schema<"tournament.DivisionGridMarketplaceImportRequest">>;

export type DivisionGridMarketplacePreflightResult = Schema<"tournament.DivisionGridMarketplacePreflightResult">;

export type DivisionGridImportJob = Schema<"tournament.DivisionGridImportJobRead">;

export type DivisionGridReadinessSource = Schema<"tournament.DivisionGridReadinessSource">;

export type DivisionGridActivationReadiness = Schema<"tournament.DivisionGridActivationReadiness">;

export type DivisionGridSaveResult = Schema<"tournament.DivisionGridSaveResult">;

export type DivisionGridPortableDocument = Schema<"tournament.DivisionGridPortableDocument">;

/** User-held v1 files carry the old native-range names and have no discipline. */
export type DivisionGridPortableImportDocument =
  | Schema<"tournament.DivisionGridPortableDocumentInput">
  | (Omit<DivisionGridPortableDocument, "schema_version" | "discipline" | "versions"> & {
      schema_version: "division-grid/v1";
      versions: Array<
        Omit<DivisionGridPortableDocument["versions"][number], "tiers"> & {
          tiers: Array<
            Omit<DivisionTier, "native_rank_min" | "native_rank_max"> & {
              ow_rank_min?: number | null;
              ow_rank_max?: number | null;
            }
          >;
        }
      >;
    });

/** Trust tier of a workspace. New self-service workspaces start `unverified`
 * and stay off the public home-page directory until a superuser reviews them;
 * the directory lists `verified` and `trusted`, and badges the latter. */
export type WorkspaceVerificationStatus = "unverified" | "verified" | "trusted";

/** `scope` of `GET /api/v1/workspaces`. `public` is the shared home-page
 * directory (no hidden, no `unverified` — identical for superusers), `admin`
 * the management list, `all` the switcher's union of both. */
export type WorkspaceListScope = "public" | "admin" | "all";

/** A Discord guild the signed-in user administers, from `GET /api/v1/me/discord-guilds`. */
export type ManageableDiscordGuild = Schema<"app.WorkspaceDiscordGuildOption">;

export type AchievementEvalMode = Workspace["achievement_eval_mode"];

export type Workspace = Narrow<
  Schema<"app.WorkspaceRead">,
  { verification_status: WorkspaceVerificationStatus }
>;

/** A row of `GET /api/v1/workspaces`: every field but the grids, which a list of every workspace cannot afford. */
export type WorkspaceListItem = Narrow<
  Schema<"app.WorkspaceListItem">,
  { verification_status: WorkspaceVerificationStatus }
>;

/**
 * `Workspace.owner_id` resolved to a person — the account accountable for the
 * workspace (and counted against the per-account create cap).
 *
 * Not a field on `Workspace`: that model comes from the anonymous, edge-cached
 * `/api/v1/workspaces` reads, so the owner lives behind its own
 * `workspace.update`-gated endpoint. `null` from the API means no owner is
 * stamped at all (every workspace predating self-service creation).
 */
export type WorkspaceOwner = Schema<"app.WorkspaceOwnerRead">;

/**
 * Organiser-controlled branding: 4 seed colours (primary/secondary/background/
 * surface) that derive the full palette, plus 6 optional core-palette overrides
 * (accent/foreground/muted/border/ring/destructive) that win when set.
 */
export interface WorkspaceBranding {
  branding_enabled: boolean;
  brand_primary: string | null;
  brand_secondary: string | null;
  brand_background: string | null;
  brand_surface: string | null;
  brand_accent?: string | null;
  brand_foreground?: string | null;
  brand_muted?: string | null;
  brand_border?: string | null;
  brand_ring?: string | null;
  brand_destructive?: string | null;
}

export type WorkspaceSystemRole = "owner" | "admin" | "referee" | "host" | "caster" | "player";

/** The roles the public "Кто ведёт" list shows, highest first. */
export type WorkspaceStaffRole = "owner" | "admin" | "referee";

/**
 * One person on the public staff list (`GET /api/v1/workspaces/{id}/staff`):
 * members holding owner/admin/referee who have a player profile, one row per
 * person at their highest role. `name` is the player name (BattleTag) the
 * profile URL is built from (`getPlayerSlug`).
 */
export type WorkspaceStaffMember = Schema<"app.WorkspaceStaffMember">;

export type WorkspaceMember = Schema<"app.WorkspaceMemberRead">;
