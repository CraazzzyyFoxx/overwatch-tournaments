import { apiFetch } from "@/lib/api/fetch";
import type { CastLiveReport } from "@/types/cast.types";

const base = (workspaceId: number, encounterId: number) => `/api/v1/streams/cast/${workspaceId}/matches/${encounterId}`;

/**
 * What the players of a match say to the broadcast and hear from it. Apart from
 * `castService`, which carries every scene of every theme: this one is on all
 * pages of the site, with the reading of game logs.
 */
const castMatchService = {
  /** Whom to invite to the game lobby. For the players of a match on air or next; 403 for anyone else. */
  async getInvite(workspaceId: number, encounterId: number): Promise<{ invite_tag: string | null }> {
    return apiFetch(`${base(workspaceId, encounterId)}/invite`, { skipWorkspace: true }).then((response) =>
      response.json()
    );
  },

  /**
   * The log of the map in play, told by whoever made the game lobby: a captain
   * of the match, or the caster. A streak or a win is 409 once another match is
   * on air; a state is taken of any match.
   */
  async reportLive(workspaceId: number, encounterId: number, report: CastLiveReport): Promise<void> {
    await apiFetch(`${base(workspaceId, encounterId)}/live`, {
      method: "POST",
      body: report,
      skipWorkspace: true,
      // The log is not read on until this one is answered.
      signal: AbortSignal.timeout(10_000)
    });
  }
};

export default castMatchService;
