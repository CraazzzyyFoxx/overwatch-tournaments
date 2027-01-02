import { apiFetch } from "@/lib/api/fetch";
import type { Schema } from "@/types/api";

/**
 * The mix engine's knobs, held per account rather than per mix.
 *
 * A host runs the same pickup night the same way every week, so these lived on
 * the wrong object: stored per mix they had to be re-set (or cloned) for every
 * new game, and every mix carried its own copy of the same three numbers.
 * They belong to the person balancing, and a mix balances with the knobs of
 * the host it belongs to -- the same account whose rank book it already
 * resolves against.
 *
 * `null` everywhere means "not set": the engine's own default applies, and
 * nothing is stored.
 *
 * A write of `points_by_discipline` carries only the games it changes, `0`
 * turning one off, and the server merges them in: the number is also written
 * from the mix, and a page left open must not bring an old one back.
 */
export type MixBalancerPreferences = Schema<"balancer.UserMixPreferencesRead">;

/** The two ways a host's rank book reacts to a recorded match. */
export type MixRatingMode = MixBalancerPreferences["rating_mode"];

export type MixBalancerPreferencesRead = MixBalancerPreferences;

export const mixPreferencesKeys = {
  /** One row per account; the caller is always its own subject. */
  all: ["mix-preferences"] as const,
};

export const mixPreferencesService = {
  get(): Promise<MixBalancerPreferencesRead> {
    return apiFetch("/api/v1/balancer/me/mix-preferences").then((r) => r.json());
  },

  /** Replaces the row, `points_by_discipline` aside: every knob travels, `null` clearing it back to the default. */
  update(preferences: Schema<"balancer.UserMixPreferencesUpsert">): Promise<MixBalancerPreferencesRead> {
    return apiFetch("/api/v1/balancer/me/mix-preferences", {
      method: "PUT",
      body: preferences,
    }).then((r) => r.json());
  },
};
