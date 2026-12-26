"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { SettingGroup, SettingRow, settingHintId } from "@/components/kit/SettingRow";
import { Switch } from "@/components/ui/switch";
import { usePermissions } from "@/hooks/usePermissions";
import meService from "@/services/me.service";
import { revalidateUser } from "@/app/actions/users";
import { userQueryKeys } from "@/lib/users/query-keys";

export default function PrivacySection() {
  const t = useTranslations("accountSettings");
  const { canUseCapability } = usePermissions();
  const queryClient = useQueryClient();

  // Same query as the profile tab's linked accounts: the flag rides on the
  // social profile, so both tabs read and write one cache entry.
  const socialQuery = useQuery({
    queryKey: userQueryKeys.mySocial(),
    queryFn: () => meService.getSocialAccounts(),
    enabled: canUseCapability("account.social")
  });
  // Only an explicit `false` is a veto: responses cached before the flag
  // existed omit it entirely, and the backend default is "allowed" — the same
  // rule the per-account row applies to `visible_global`.
  const streamVisible = socialQuery.data?.stream_visible !== false;
  const sessionsVisible = socialQuery.data?.sessions_visible !== false;

  // The endpoint answers with the refreshed user, so the switch state comes
  // straight from the server; revalidating busts the Next Data Cache so the
  // public pages follow at once.
  const setVisibility = useMutation({
    mutationFn: ({ kind, visible }: { kind: "stream" | "sessions"; visible: boolean }) =>
      kind === "sessions" ? meService.setSessionsVisibility(visible) : meService.setStreamVisibility(visible),
    onSuccess: (user, { kind }) => {
      void revalidateUser(user.id);
      queryClient.setQueryData(userQueryKeys.mySocial(), user);
      if (kind === "sessions") void queryClient.invalidateQueries({ queryKey: userQueryKeys.statsAll(user.id) });
    },
    meta: { errorTitle: t("privacyFailed"), errorRow: ({ kind }: { kind: string }) => kind, retrySafe: true }
  });
  const disabled = !socialQuery.data || setVisibility.isPending;

  return (
    <>
      <SettingGroup id="privacy-stream" level={4} title={t("stream.title")} description={t("stream.footnote")}>
        <SettingRow htmlFor="stream-visibility" label={t("stream.toggleLabel")} hint={t("stream.toggleDesc")}>
          <Switch
            id="stream-visibility"
            aria-describedby={settingHintId("stream-visibility")}
            checked={streamVisible}
            // Never let the switch act on a guess: without a loaded response
            // there is no current value to invert, and a wrong payload here
            // silently re-publishes a stream the user meant to hide.
            disabled={disabled}
            onCheckedChange={(visible) => setVisibility.mutate({ kind: "stream", visible })}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup id="privacy-sessions" level={4} title={t("sessionsVisibility.title")}>
        <SettingRow
          htmlFor="sessions-visibility"
          label={t("sessionsVisibility.toggleLabel")}
          hint={t("sessionsVisibility.toggleDesc")}
        >
          <Switch
            id="sessions-visibility"
            aria-describedby={settingHintId("sessions-visibility")}
            checked={sessionsVisible}
            disabled={disabled}
            onCheckedChange={(visible) => setVisibility.mutate({ kind: "sessions", visible })}
          />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
