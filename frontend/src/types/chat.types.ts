import type { Narrow, Schema } from "@/types/api";

/**
 * The room chat wire shape (`shared/services/chat/schemas.py`). Identical for
 * every room kind by construction — one component, one hook and one service
 * serve the pre-game room and the draft room, parameterized only by the room
 * descriptor in `@/lib/realtime/chat-rooms`.
 */

/**
 * Who a participant is IN THIS ROOM. `home`/`away` name a pre-game side,
 * `captain` a drafting team's captain, `player` a mix match's player, `staff`
 * an organizer, `spectator` anybody who may watch but never write. Stored per
 * message, never derived: swapping a captain must not relabel a whole history.
 */
type ChatRole = "home" | "away" | "captain" | "player" | "staff" | "spectator";

export type ChatMessage = Narrow<
  Schema<"tournament.ChatMessageRead">,
  { author_role: ChatRole }
>;

export type ChatSettings = Schema<"tournament.ChatSettings">;

type ChatViewer = Narrow<
  Schema<"tournament.ChatViewer">,
  { role: ChatRole }
>;

export type ChatMute = Schema<"tournament.ChatMuteRead">;

/**
 * One round trip answers everything the panel renders: the messages, whether
 * this viewer may type, whether they are muted, whether spectators can see the
 * room at all, and — for a moderator only — who is currently muted.
 */
export type ChatEnvelope = Narrow<
  Schema<"tournament.ChatEnvelope">,
  { messages: ChatMessage[]; viewer: ChatViewer }
>;

/**
 * Every `chat.*` realtime payload, flattened into one optional-field shape the
 * way `DraftEventData` is: `chat.message` carries a whole `ChatMessage`,
 * `chat.muted` a whole `ChatMute`, and the other three carry one field each.
 */
export interface ChatEventData {
  id?: number;
  created_at?: string;
  auth_user_id?: number;
  author_name?: string;
  author_role?: ChatRole;
  body?: string;
  author_avatar_url?: string | null;
  muted_until?: string | null;
  reason?: string | null;
  created_by_auth_user_id?: number;
  spectators_can_read?: boolean;
}
