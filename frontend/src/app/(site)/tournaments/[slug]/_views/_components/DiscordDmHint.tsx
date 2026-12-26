"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { notificationQueryKeys } from "@/lib/notifications/query-keys";
import { notify } from "@/lib/notify";
import notificationService from "@/services/notification.service";

const POLL_MS = 3_000;
const POLL_FOR_MS = 30_000;

/**
 * The bot's last message to the viewer was refused by Discord: how to let it through, and a check that sends the missed
 * message again. Nothing for an account without Discord, whose state is not even asked for.
 */
export function DiscordDmHint() {
  const t = useTranslations("registration.myCard.discordDm");
  const queryClient = useQueryClient();
  const preferences = useQuery({
    queryKey: notificationQueryKeys.preferences(),
    queryFn: () => notificationService.preferences(),
    staleTime: 60_000
  });
  // A check nobody answered in time is no longer waited for; the button asks about it again.
  const [gaveUp, setGaveUp] = useState(false);
  const dm = useQuery({
    queryKey: notificationQueryKeys.discordDm(),
    queryFn: () => notificationService.discordDm(),
    enabled: preferences.data?.discord_linked === true,
    refetchInterval: (query) => (query.state.data?.state === "checking" && !gaveUp ? POLL_MS : false),
    // The reader is likely in Discord, looking for the message.
    refetchIntervalInBackground: true
  });
  const state = dm.data?.state;
  const checking = state === "checking";
  if (gaveUp && !checking) setGaveUp(false);
  useEffect(() => {
    if (!checking || gaveUp) return;
    const id = window.setTimeout(() => setGaveUp(true), POLL_FOR_MS);
    return () => window.clearTimeout(id);
  }, [checking, gaveUp]);

  const last = useRef(state);
  useEffect(() => {
    if (state === "ok" && last.current !== undefined && last.current !== "ok") notify.success(t("arrived"));
    last.current = state;
  }, [state, t]);

  const check = useMutation({
    mutationFn: () => notificationService.checkDiscordDm(),
    onSuccess: async (answer) => {
      // A read sent before the check must not put the old state back.
      await queryClient.cancelQueries({ queryKey: notificationQueryKeys.discordDm() });
      queryClient.setQueryData(notificationQueryKeys.discordDm(), answer);
    },
    onError: (error) => {
      notify.apiError(error);
      void queryClient.invalidateQueries({ queryKey: notificationQueryKeys.discordDm() });
    }
  });

  if (!preferences.data?.discord_linked || !dm.data || state === "ok") return null;

  const waiting = check.isPending || (checking && !gaveUp);
  return (
    <Alert tone="warning" className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <AlertTitle>{t("title")}</AlertTitle>
        <AlertDescription>{t("note")}</AlertDescription>
      </div>
      {checking || dm.data.can_check ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={waiting}
          onClick={() => {
            if (!checking) {
              check.mutate();
              return;
            }
            // Already sent, not yet answered: followed further, not sent twice.
            setGaveUp(false);
            void dm.refetch();
          }}
        >
          {waiting ? <Spinner /> : null}
          {t("check")}
        </Button>
      ) : null}
    </Alert>
  );
}
