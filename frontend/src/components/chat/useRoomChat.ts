"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";

import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useRealtimeTopic } from "@/hooks/useRealtimeTopic";
import { ApiError } from "@/lib/api/error";
import { roomChatQueryKey, type ChatRoomDescriptor } from "@/lib/realtime/chat-rooms";
import { WordedError } from "@/lib/worded-error";
import roomChatService from "@/services/roomChat.service";
import type {
  ChatEnvelope,
  ChatEventData,
  ChatMessage,
  ChatMute,
  ChatSettings
} from "@/types/chat.types";

/** Server-side cap on a single message, mirrored for client-side guidance. */
export const MAX_CHAT_LENGTH = 500;

/**
 * Fold rows into the list. A message arrives at least twice — the sender gets
 * it as the POST reply AND over the socket — so `id` is the dedupe key. It is
 * also the server's total order, which is what the list is sorted by: a
 * catch-up batch is not guaranteed to land after what is already on screen.
 */
function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export function useRoomChat(room: ChatRoomDescriptor) {
  const t = useTranslations("chat");
  const queryClient = useQueryClient();
  const { user } = useAuthProfile();
  const queryKey = roomChatQueryKey(room);

  const envelope = useQuery({
    queryKey,
    queryFn: () => roomChatService.getEnvelope(room),
    // A 403 is a verdict, not a hiccup: retrying it just delays hiding the panel.
    retry: false
  });

  /** Rewrite the cached envelope, unless the viewer has no envelope at all. */
  const patch = (update: (current: ChatEnvelope) => ChatEnvelope) => {
    queryClient.setQueryData<ChatEnvelope | null>(queryKey, (current) =>
      current == null ? current : update(current)
    );
  };

  /**
   * Re-read the room from the newest message on screen. This is the reconnect
   * path AND the repair for a dropped Redis publish (at-most-once pub/sub can
   * lose a frame with no disconnect at all), and it re-answers `viewer` and
   * `settings` from the server.
   */
  const refresh = async () => {
    const current = queryClient.getQueryData<ChatEnvelope | null>(queryKey);
    if (current == null) return; // not resolved, or already forbidden
    const fresh = await roomChatService.getEnvelope(room, {
      afterId: current.messages.at(-1)?.id
    });
    queryClient.setQueryData<ChatEnvelope | null>(queryKey, (previous) =>
      fresh == null || previous == null
        ? fresh
        : { ...fresh, messages: mergeMessages(previous.messages, fresh.messages) }
    );
  };

  const applyMessage = (message: ChatMessage) =>
    patch((current) => ({ ...current, messages: mergeMessages(current.messages, [message]) }));

  const applyDeleted = (messageId: number) =>
    patch((current) => ({
      ...current,
      messages: current.messages.filter((message) => message.id !== messageId)
    }));

  const applyMute = (mute: ChatMute) =>
    patch((current) => ({
      ...current,
      mutes: [...current.mutes.filter((row) => row.auth_user_id !== mute.auth_user_id), mute],
      viewer:
        mute.auth_user_id === user?.id
          ? { ...current.viewer, can_write: false, muted_until: mute.muted_until }
          : current.viewer
    }));

  const applyUnmute = (authUserId: number) =>
    patch((current) => ({
      ...current,
      mutes: current.mutes.filter((row) => row.auth_user_id !== authUserId),
      viewer:
        authUserId === user?.id
          ? // The mute was the only thing suppressing the write right, and the
            // right itself is the role's: everyone but a spectator may type.
            { ...current.viewer, can_write: current.viewer.role !== "spectator", muted_until: null }
          : current.viewer
    }));

  const applySettings = (settings: ChatSettings) =>
    patch((current) => ({ ...current, settings }));

  // A spectator of a room closed to spectators gets the room as closed (no messages), not an error: there is nothing
  // to show them and nothing to subscribe to -- the gateway denies them this topic too. Null until the envelope
  // resolved, so nobody subscribes first and costs a rejected frame and an ACL query.
  const readable =
    envelope.data != null &&
    (envelope.data.viewer.role !== "spectator" || envelope.data.settings.spectators_can_read);
  const topic = readable ? room.topic : null;

  useRealtimeTopic<ChatEventData>(
    topic,
    (event) => {
      const data = event.data;
      switch (event.event_type) {
        case "chat.message": {
          // `ChatMessageRead`, dumped verbatim onto the event by the shared
          // service — the same rows the history read returns.
          const message = data as ChatMessage;
          applyMessage(message);
          return;
        }
        case "chat.message_deleted":
          if (data.id != null) applyDeleted(data.id);
          return;
        case "chat.muted": {
          // `ChatMuteRead`, likewise dumped verbatim.
          const mute = data as ChatMute;
          applyMute(mute);
          return;
        }
        case "chat.unmuted":
          if (data.auth_user_id != null) applyUnmute(data.auth_user_id);
          return;
        case "chat.visibility_changed":
          if (data.spectators_can_read == null) return;
          // Closing the room to spectators hides it from a spectator right here; the server drops their subscription
          // on the same event.
          applySettings({ spectators_can_read: data.spectators_can_read });
          return;
        default:
          return;
      }
    },
    [],
    () => void refresh()
  );

  // No optimistic insert anywhere: the reply is the authoritative row and lands
  // through the same dedupe as the socket copy, so whichever arrives first wins
  // and the other is a no-op.
  const send = useMutation({
    mutationFn: (body: string) => roomChatService.postMessage(room, body),
    onSuccess: applyMessage,
    meta: { suppressErrorToast: true, errorTitle: t("sendFailed") },
    // 429 is the throttle, 403 + `chat_muted` a mute the envelope did not know about yet (muted mid-compose).
    onError: (error) => {
      const title = t("sendFailed");
      const status = error instanceof ApiError ? error.status : null;
      if (status === 429) notify.apiError(new WordedError(t("throttled")), { title });
      else if (status === 403 && (error as ApiError).details.some((detail) => detail.code === "chat_muted")) {
        notify.apiError(new WordedError(t("sendMuted")), { title });
      } else notify.apiError(error, { title });
    }
  });

  const remove = useMutation({
    mutationFn: (messageId: number) => roomChatService.deleteMessage(room, messageId),
    onSuccess: (_result, messageId) => applyDeleted(messageId),
    meta: { errorTitle: t("deleteFailed"), errorRow: (messageId: number) => messageId }
  });

  const setVisibility = useMutation({
    mutationFn: (spectatorsCanRead: boolean) =>
      roomChatService.setSettings(room, spectatorsCanRead),
    onSuccess: applySettings,
    meta: { errorTitle: t("visibilityFailed") }
  });

  const mute = useMutation({
    mutationFn: ({ authUserId, minutes }: { authUserId: number; minutes: number | null }) =>
      roomChatService.setMute(room, authUserId, minutes),
    onSuccess: applyMute,
    meta: { errorTitle: t("muteFailed"), errorRow: ({ authUserId }: { authUserId: number }) => authUserId }
  });

  const unmute = useMutation({
    mutationFn: (authUserId: number) => roomChatService.clearMute(room, authUserId),
    onSuccess: (_result, authUserId) => applyUnmute(authUserId),
    meta: { errorTitle: t("muteFailed"), errorRow: (authUserId: number) => authUserId }
  });

  return {
    messages: envelope.data?.messages ?? [],
    settings: envelope.data?.settings ?? null,
    viewer: envelope.data?.viewer ?? null,
    mutes: envelope.data?.mutes ?? [],
    /**
     * The viewer may read the room. A room closed to this spectator, a refused
     * read, a pending load and a hard failure all read as "no room here", and
     * the panel renders nothing for all of them: it must not advertise a back
     * channel it will not let the viewer read.
     */
    visible: readable,
    send,
    remove,
    setVisibility,
    mute,
    unmute
  };
}
