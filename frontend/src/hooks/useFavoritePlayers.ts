"use client";

import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import meService from "@/services/me.service";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { rememberFavoritesPrompt, wasFavoritesPromptShown } from "@/lib/notifications/favorites-prompt";
import { notificationQueryKeys } from "@/lib/notifications/query-keys";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { userQueryKeys } from "@/lib/users/query-keys";
import notificationService from "@/services/notification.service";

// Single shared cache key: the star button, the profile toolbar, and the
// account-settings list all read/write the same list, so favoriting from any
// one of them must invalidate the other two instead of leaving them stale.
const FAVORITE_PLAYERS_QUERY_KEY = userQueryKeys.favoritePlayers();

export function useFavoritePlayers() {
  const { user } = useAuthProfile();
  const query = useQuery({
    queryKey: FAVORITE_PLAYERS_QUERY_KEY,
    queryFn: () => meService.getFavoritePlayers(),
    enabled: !!user,
  });
  const queryClient = useQueryClient();
  const t = useTranslations("notifications.favoritesPrompt");
  const tFavorite = useTranslations("common.favorite");
  const favoriteIds = useMemo(() => new Set((query.data ?? []).map((p) => p.id)), [query.data]);

  // Once per browser, and only where the switch would do something: without a linked Discord there is nobody to write to.
  // Nor about the viewer themselves: they get no messages about their own events.
  const offerDiscordMessages = async (starredId: number) => {
    if (wasFavoritesPromptShown() || user?.linkedPlayers.some((player) => player.playerId === starredId)) return;
    const preferences = await queryClient
      .fetchQuery({
        queryKey: notificationQueryKeys.preferences(),
        queryFn: () => notificationService.preferences(),
        staleTime: 60_000,
        meta: { suppressErrorToast: true },
      })
      .catch(() => null);
    if (!preferences?.discord_linked || preferences.discord_dm.favorites || wasFavoritesPromptShown()) return;

    rememberFavoritesPrompt();
    notify.message(t("title"), {
      description: t("description"),
      duration: 12_000,
      action: {
        label: t("action"),
        onClick: () => {
          notificationService.updatePreferences({ discord_dm: { favorites: true } }).then(
            () => {
              // Read again rather than taken from the answer: the settings panel may be saving another switch.
              void queryClient.invalidateQueries({ queryKey: notificationQueryKeys.preferences() });
              notify.success(t("enabled"));
            },
            (error: unknown) => notify.apiError(error, { title: t("enableFailed") })
          );
        },
      },
    });
  };

  const add = useMutation({
    mutationFn: (id: number) => meService.addFavoritePlayer(id),
    onSuccess: (_result, id) => {
      void offerDiscordMessages(id);
      return queryClient.invalidateQueries({ queryKey: FAVORITE_PLAYERS_QUERY_KEY });
    },
    meta: { errorTitle: tFavorite("addFailed"), errorRow: (id: number) => id },
  });
  const remove = useMutation({
    mutationFn: (id: number) => meService.removeFavoritePlayer(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: FAVORITE_PLAYERS_QUERY_KEY }),
    meta: { errorTitle: tFavorite("removeFailed"), errorRow: (id: number) => id, retrySafe: true },
  });

  return {
    favoritePlayers: query.data ?? [],
    favoriteIds,
    isFavorited: (id: number) => favoriteIds.has(id),
    toggle: (id: number) => (favoriteIds.has(id) ? remove.mutate(id) : add.mutate(id)),
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}
