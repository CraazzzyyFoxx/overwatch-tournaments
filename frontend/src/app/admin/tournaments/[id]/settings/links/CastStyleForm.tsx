"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { SaveBar } from "@craazzzyyfoxx/admin-kit/kit/SaveBar";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { SettingGroup, SettingRow, SettingsGrid } from "@/components/kit/SettingRow";
import { useUnsavedReporter } from "@/components/kit/SettingsContinuation";
import { useScopedSettingsForm } from "@/components/kit/useScopedSettingsForm";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { CAST_THEME_KEYS } from "@/lib/cast/themes";
import castService from "@/services/cast.service";
import type { CastTournamentStyleWrite } from "@/types/cast.types";

const INHERIT = "inherit";
const TEMPLATE = "template";
const FIELD = "settings-cast-style";

/** Which theme or which of the community's styles this tournament is broadcast in. */
export function CastStyleForm({
  workspaceId,
  tournamentId
}: Readonly<{ workspaceId: number; tournamentId: number }>) {
  const t = useTranslations("cast.styles.tournament");
  const tTheme = useTranslations("cast.themes");
  const reportUnsaved = useUnsavedReporter();
  const queryClient = useQueryClient();
  const styleKey = castQueryKeys.tournamentStyle(workspaceId, tournamentId);
  const stylesQuery = useQuery({
    queryKey: castQueryKeys.styles(workspaceId),
    queryFn: () => castService.listStyles(workspaceId)
  });
  const chosenQuery = useQuery({
    queryKey: styleKey,
    queryFn: () => castService.getTournamentStyle(workspaceId, tournamentId)
  });
  const styles = stylesQuery.data;
  const chosen = chosenQuery.data;

  const baseline = useMemo(
    () =>
      chosen
        ? { style: chosen.choice === "style" ? String(chosen.style_id) : (chosen.theme ?? chosen.choice) }
        : null,
    [chosen]
  );
  const { form, patch, dirty, summary, error, saving, save, discard } = useScopedSettingsForm({
    baseline,
    toPayload: (current, base) => (current.style === base.style ? {} : current),
    submit: async (_, { style }) => {
      const theme = CAST_THEME_KEYS.find((key) => key === style);
      const choice: CastTournamentStyleWrite =
        style === INHERIT || style === TEMPLATE
          ? { choice: style }
          : theme
            ? { choice: "theme", theme }
            : { choice: "style", style_id: Number(style) };
      queryClient.setQueryData(
        styleKey,
        await castService.setTournamentStyle(workspaceId, tournamentId, choice)
      );
    },
    onSaved: () => {
      void queryClient.invalidateQueries({
        queryKey: castQueryKeys.styles(workspaceId),
        exact: true
      });
      void queryClient.invalidateQueries({ queryKey: castQueryKeys.tournamentStyles(workspaceId) });
    }
  });

  const loadError = stylesQuery.error ?? chosenQuery.error;
  // What the previous tournament gives is only told while it is the choice in force.
  const inherited =
    chosen?.choice !== INHERIT
      ? undefined
      : chosen.effective_style_id !== null
        ? styles?.find((style) => style.id === chosen.effective_style_id)?.name
        : chosen.effective_theme
          ? tTheme(chosen.effective_theme)
          : t("template");

  return (
    // Its own box: the save bar sticks to the card it saves, not over the next form's bar.
    <div>
      <SettingsGrid>
        <SettingGroup
          id="cast"
          title={t("title")}
          actions={
            <Button asChild variant="link" size="sm">
              <Link href="/admin/settings/cast">{t("manage")}</Link>
            </Button>
          }
        >
          <SettingRow htmlFor={FIELD} label={t("label")} hint={t("hint")}>
            {loadError ? (
              <LoadErrorNote
                error={loadError}
                onRetry={() => {
                  void stylesQuery.refetch();
                  void chosenQuery.refetch();
                }}
              />
            ) : form && styles ? (
              <Select value={form.style} onValueChange={(style) => patch({ style })}>
                <SelectTrigger id={FIELD} size="sm" className="w-full @md:w-80">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={INHERIT}>
                    {inherited ? t("inheritNamed", { name: inherited }) : t("inherit")}
                  </SelectItem>
                  <SelectItem value={TEMPLATE}>{t("template")}</SelectItem>
                  {CAST_THEME_KEYS.map((theme) => (
                    <SelectItem key={theme} value={theme}>
                      {t("theme", { name: tTheme(theme) })}
                    </SelectItem>
                  ))}
                  {styles.map((style) => (
                    <SelectItem key={style.id} value={String(style.id)}>
                      {style.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Skeleton className="h-8 w-full rounded-lg @md:w-80" />
            )}
          </SettingRow>
        </SettingGroup>
      </SettingsGrid>
      <SaveBar
        onDirtyChange={reportUnsaved}
        dirty={dirty}
        summary={summary}
        error={error}
        saving={saving}
        onDiscard={discard}
        onSave={save}
      />
    </div>
  );
}
