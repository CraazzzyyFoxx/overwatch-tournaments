import type { CustomGame, CustomGameDiscordPost, MixSelfSignup } from "@/services/custom-game.service";

/** The live signup post: the NEWEST `mix.signup` row, the one a re-post just created. */
export function signupPostOf(game: CustomGame): CustomGameDiscordPost | null {
  return (game.discord_posts ?? []).findLast((row) => row.kind === "mix.signup") ?? null;
}

/** The newest post of the evening's results, the one the button replaces. */
export function summaryPostOf(game: CustomGame): CustomGameDiscordPost | null {
  return (game.discord_posts ?? []).findLast((row) => row.kind === "mix.summary") ?? null;
}

/**
 * The mode a signup post goes out in. Posting the card IS opening signup
 * (`signup_post` writes the mode server-side), so a closed mix opens with new
 * players in play -- and every label that triggers this says so.
 */
export function postModeOf(mode: MixSelfSignup): "pool" | "benched" {
  return mode === "benched" ? "benched" : "pool";
}
