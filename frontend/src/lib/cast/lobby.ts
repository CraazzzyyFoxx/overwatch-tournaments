import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import type { CastLobbyState } from "@/types/cast.types";

/** What the teams of a picked match are told about the caster. */
export interface CasterCall {
  /** To wait for him, or his answer. */
  told: "waiting" | CastLobbyState;
  /** He said so himself; otherwise the time simply ran out. */
  answered: boolean;
  /** Milliseconds until they start without him; `null` while he is busy with another match and not late yet. */
  left: number | null;
}

type Calling = Pick<
  ReceivedCastState,
  "encounter_id" | "next_encounter_id" | "lobby" | "next_lobby" | "wait_until" | "server_time" | "receivedAt"
>;

/** `null` for a match that is not picked. Nobody waits for ever: the server's deadline releases the teams by itself. */
export function casterCall(cast: Calling, encounterId: number, now: number): CasterCall | null {
  const onAir = cast.encounter_id === encounterId;
  if (!onAir && cast.next_encounter_id !== encounterId) return null;
  const answer = onAir ? cast.lobby : cast.next_lobby;
  if (answer) return { told: answer, answered: true, left: null };
  if (!onAir && cast.encounter_id !== null) return { told: "waiting", answered: false, left: null };
  // By this computer's clock only the time since the answer arrived: it may be minutes off the server's.
  const left = cast.wait_until
    ? Date.parse(cast.wait_until) - Date.parse(cast.server_time) - (now - cast.receivedAt)
    : 0;
  return { told: left > 0 ? "waiting" : "released", answered: false, left: Math.max(left, 0) };
}
