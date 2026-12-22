import type {
  PrizeCurrency,
  PrizePool,
  Tournament,
  TournamentDisplayStatus
} from "@/types/tournament.types";
import type { Tone } from "@craazzzyyfoxx/admin-kit/ui/tone";
import type { TournamentUpdateInput } from "@/types/admin.types";
import { normalizeChallongeSlug } from "@/lib/tournament/challonge";

export interface PrizePlaceForm {
  place_from: number;
  place_to: number;
  amount: number | null;
  text: string;
}

/** The pool as it is being edited: always there, and possibly holding rows not filled in yet. */
export interface PrizePoolForm {
  currency: PrizeCurrency;
  amount: number | null;
  places: PrizePlaceForm[];
}

export type TournamentFormState = {
  name: string;
  description: string;
  /** Published regulations, Markdown source. Blank = nothing published. */
  rules: string;
  challonge_slug: string;
  // Public-URL slug (`/tournaments/<slug>`); renaming it redirects the old link.
  slug: string;
  is_finished: boolean;
  is_hidden: boolean;
  start_date: string;
  end_date: string;
  auto_transitions_enabled: boolean;
  discord_broadcasts_enabled: boolean;
  discord_dms_enabled: boolean;
  logs_official: boolean;
  /** Seconds, 0..900. */
  pov_stream_delay_s: number;
  division_grid_version_id: number | null;
  prize_pool: PrizePoolForm;
};

/**
 * Tone of a tournament's status pill (hub header, tournaments list).
 *
 * Statuses are not qualities, so this is not a good/bad scale: `live` is the
 * one that wants attention, a finished tournament is neutral, everything
 * before kickoff is informational. A `Record` rather than a `switch` with a
 * default, so a new lifecycle status is a compile error here instead of
 * silently rendering grey.
 */
export const TOURNAMENT_STATUS_TONE: Record<TournamentDisplayStatus, Tone> = {
  announcement: "info",
  registration: "info",
  check_in: "info",
  forming: "info",
  live: "danger",
  completed: "success",
  archived: "neutral"
};

function toDateInput(value?: Date | string | null) {
  if (!value) return "";
  return new Date(value).toISOString().split("T")[0] ?? "";
}

function getPrizePoolForm(pool: PrizePool | null | undefined): PrizePoolForm {
  return {
    currency: pool?.currency ?? "RUB",
    amount: pool?.amount ?? null,
    places: (pool?.places ?? []).map((row) => ({
      place_from: row.place_from,
      place_to: row.place_to,
      amount: row.amount ?? null,
      text: row.text ?? ""
    }))
  };
}

/**
 * What the form saves: a row with neither money nor text is not a prize yet, and nothing at all is no pool.
 * Rows go by place, as the server stores them, so rows entered out of order do not stay "unsaved".
 */
export function normalizePrizePool(form: PrizePoolForm): PrizePool | null {
  const places = form.places
    .map((row) => ({ ...row, text: row.text.trim() || null }))
    .filter((row) => row.amount !== null || row.text !== null)
    .sort((a, b) => a.place_from - b.place_from);
  if (form.amount === null && places.length === 0) return null;
  return { currency: form.currency, amount: form.amount, places };
}

export function getTournamentForm(tournament: Tournament): TournamentFormState {
  return {
    name: tournament.name,
    description: tournament.description ?? "",
    rules: tournament.rules ?? "",
    challonge_slug: tournament.challonge_slug ?? "",
    slug: tournament.slug,
    is_finished: tournament.is_finished,
    is_hidden: tournament.is_hidden ?? false,
    start_date: toDateInput(tournament.start_date),
    end_date: toDateInput(tournament.end_date),
    auto_transitions_enabled: tournament.auto_transitions_enabled ?? true,
    discord_broadcasts_enabled: tournament.discord_broadcasts_enabled ?? true,
    discord_dms_enabled: tournament.discord_dms_enabled ?? true,
    logs_official: tournament.logs_official ?? false,
    pov_stream_delay_s: tournament.pov_stream_delay_s ?? 0,
    division_grid_version_id: tournament.division_grid_version_id ?? null,
    prize_pool: getPrizePoolForm(tournament.prize_pool)
  };
}

// Every field `TournamentUpdateInput` can carry, keyed the same as
// `TournamentFormState`. Kept in one place so the diff below and
// `getTournamentForm` above cannot drift out of sync field-by-field.
type TournamentUpdateValues = Required<Omit<TournamentUpdateInput, "description" | "rules" | "challonge_slug" | "division_grid_version_id" | "prize_pool">> & {
  description: string | null;
  rules: string | null;
  challonge_slug: string | null;
  division_grid_version_id: number | null;
  prize_pool: PrizePool | null;
};

function normalizeTournamentFormValues(form: TournamentFormState): TournamentUpdateValues {
  return {
    name: form.name.trim(),
    description: form.description.trim() || null,
    // Only the document's outer whitespace is touched: a trailing double space
    // INSIDE the text is a Markdown hard line break, and blanking the editor
    // unpublishes the rules rather than storing an empty document.
    rules: form.rules.trim() || null,
    challonge_slug: form.challonge_slug ? normalizeChallongeSlug(form.challonge_slug) : null,
    // Blank is a no-op on the backend (see update_tournament), not a clear.
    slug: form.slug.trim() || null,
    is_finished: form.is_finished,
    is_hidden: form.is_hidden,
    start_date: form.start_date,
    end_date: form.end_date,
    auto_transitions_enabled: form.auto_transitions_enabled,
    discord_broadcasts_enabled: form.discord_broadcasts_enabled,
    discord_dms_enabled: form.discord_dms_enabled,
    logs_official: form.logs_official,
    pov_stream_delay_s: form.pov_stream_delay_s,
    division_grid_version_id: form.division_grid_version_id,
    prize_pool: normalizePrizePool(form.prize_pool)
  };
}

/**
 * Diffs the (normalized) current form against the (normalized) initial form
 * and keeps only the fields that actually changed. The admin audit trail
 * records exactly the keys a PATCH sends (`TournamentUpdate.model_dump(exclude_unset=True)`
 * on the backend), so sending every field on every save -- even ones the
 * admin never touched -- made every edit look like a full rewrite of the
 * tournament in the audit log.
 */
export function getTournamentUpdatePayload(
  current: TournamentFormState,
  initial: TournamentFormState
): TournamentUpdateInput {
  const next = normalizeTournamentFormValues(current);
  const prev = normalizeTournamentFormValues(initial);
  const payload: TournamentUpdateInput = {};
  for (const key of Object.keys(next) as (keyof TournamentUpdateValues)[]) {
    if (JSON.stringify(next[key]) !== JSON.stringify(prev[key])) {
      (payload as Record<string, unknown>)[key] = next[key];
    }
  }
  return payload;
}
