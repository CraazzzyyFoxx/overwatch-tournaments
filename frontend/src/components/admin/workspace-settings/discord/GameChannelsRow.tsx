"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";

import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { SettingRow } from "@/components/kit/SettingRow";
import { DiscordChannelSelect } from "@/components/discord/DiscordChannelSelect";
import { useDisciplines } from "@/hooks/useDisciplineMetadata";
import type { Workspace } from "@/types/workspace.types";

/** Game code to channel id; a game without a key posts to the common channel. */
type GameChannels = Record<string, string>;

/** Whether two maps hold the same channels, whatever their identity or key order. */
export function sameChannels(a: GameChannels, b: GameChannels): boolean {
  const codes = Object.keys(a);
  return codes.length === Object.keys(b).length && codes.every((code) => a[code] === b[code]);
}

/**
 * The channels single games post to instead of the common one: a line per
 * enabled game, in the workspace's order. Nothing to tell apart with one game,
 * so no row. A channel already set always has its line, even with one game or
 * with its game switched off: posts go there until somebody clears it.
 */
export function GameChannelsRow({
  workspace,
  channels,
  onChange,
  disabled,
  pickerLabel
}: Readonly<{
  workspace: Pick<Workspace, "id" | "disciplines_enabled">;
  channels: GameChannels;
  onChange: (next: GameChannels) => void;
  disabled: boolean;
  /** Accessible name of one game's picker. */
  pickerLabel: (game: string) => string;
}>) {
  const t = useTranslations("adminWorkspace.workspaceSettings.discord");
  const id = useId();
  const { data: installed = [] } = useDisciplines(workspace.id);
  if (workspace.disciplines_enabled.length < 2 && Object.keys(channels).length === 0) return null;
  const codes = new Set([...workspace.disciplines_enabled, ...Object.keys(channels)]);

  const pick = (code: string, channelId: string) => {
    const next = { ...channels };
    if (channelId === "") delete next[code];
    else next[code] = channelId;
    onChange(next);
  };

  return (
    <SettingRow label={t("gameChannels")} hint={t("gameChannelsHint")} stacked>
      <ul aria-label={t("gameChannels")} className="flex w-full flex-col gap-2">
        {[...codes].map((code) => {
          const name = installed.find((item) => item.code === code)?.name ?? code;
          return (
            <li
              key={code}
              className="grid gap-1 @md:grid-cols-[minmax(0,1fr)_minmax(auto,14rem)] @md:items-center @md:gap-6"
            >
              <Label htmlFor={`${id}-${code}`} className="min-w-0 truncate text-sm font-normal">
                {name}
              </Label>
              <DiscordChannelSelect
                id={`${id}-${code}`}
                workspaceId={workspace.id}
                value={channels[code] ?? ""}
                onChange={(next) => pick(code, next)}
                disabled={disabled}
                ariaLabel={pickerLabel(name)}
                placeholder={t("commonChannel")}
                noneLabel={t("commonChannel")}
              />
            </li>
          );
        })}
      </ul>
    </SettingRow>
  );
}
