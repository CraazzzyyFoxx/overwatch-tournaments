"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { ThemeExample } from "@/components/cast/live/Example";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { workspaceQuery } from "@/hooks/cast/reads";
import { useCommunityColor } from "@/hooks/cast/useCommunityColor";
import { usePermissions } from "@/hooks/usePermissions";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { CAST_THEME_KEYS } from "@/lib/cast/themes";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import castService from "@/services/cast.service";
import type { CastState, CastThemeKey } from "@/types/cast.types";

import { targetClass } from "./CastButton";
import type { CastCommunity } from "./CastPanel";

/** The look of the tournament's broadcast: a ready theme, seen in motion before it is put on. */
export function ThemeStep({ community, state }: Readonly<{ community: CastCommunity; state: CastState }>) {
  const t = useTranslations("cast.panel.setup.look");
  const tTheme = useTranslations("cast.themes");
  const queryClient = useQueryClient();
  const { canAccessPermission } = usePermissions();
  const { data: workspace } = useQuery(workspaceQuery(community.id));
  const { color } = useCommunityColor(community.color, community.iconUrl);
  const [seen, setSeen] = useState<CastThemeKey>(state.theme ?? CAST_THEME_KEYS[0]);
  const choice = useMutation({
    mutationFn: ({ tournamentId, theme }: { tournamentId: number; theme: CastThemeKey }) =>
      castService.setTournamentStyle(community.id, tournamentId, { choice: "theme", theme }),
    // The event tells it too, and a panel without its socket hears nothing of that.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: castQueryKeys.state(community.id) }),
        queryClient.invalidateQueries({ queryKey: castQueryKeys.tournamentStyles(community.id) })
      ]),
    onError: (error) => notify.apiError(error, { title: t("failed") }),
    meta: { suppressErrorToast: true }
  });
  const { tournament_id: tournamentId } = state;
  const wearsOwn = state.style_id !== null;
  const isOn = !wearsOwn && state.theme === seen;

  return (
    <div className="space-y-3">
      <div className="relative aspect-video overflow-hidden rounded-lg bg-[color:var(--aqt-card)]">
        {workspace ? <ThemeExample key={seen} workspace={workspace} color={color} theme={seen} /> : null}
      </div>
      <RadioGroup
        aria-label={t("choose")}
        value={seen}
        onValueChange={(theme) => setSeen(theme as CastThemeKey)}
        className="grid-cols-3 gap-2"
      >
        {CAST_THEME_KEYS.map((theme) => (
          <RadioGroupItem key={theme} value={theme} variant="card" className="min-h-10 pointer-coarse:min-h-11">
            {tTheme(theme)}
          </RadioGroupItem>
        ))}
      </RadioGroup>
      {wearsOwn ? <p className="text-body text-[color:var(--aqt-fg-muted)] wrap-anywhere">{t("own")}</p> : null}
      {!canAccessPermission("cast.style", community.id) ? (
        <p className="text-body wrap-anywhere">{t("forbidden")}</p>
      ) : tournamentId === null ? (
        <p className="text-body wrap-anywhere">{t("noTournament")}</p>
      ) : (
        <Button
          variant={isOn ? "outline" : "default"}
          className={targetClass}
          loading={choice.isPending}
          disabled={isOn}
          onClick={() => choice.mutate({ tournamentId, theme: seen })}
        >
          {t(isOn ? "isOn" : "apply", { theme: tTheme(seen) })}
        </Button>
      )}
    </div>
  );
}
