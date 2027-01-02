"use client";

import { useTranslations } from "next-intl";

import { CAPTION_CLASS, lobbyLetter } from "@/app/balancer/mix/pickup-chrome";
import { busyVoices, voiceBlocker, voicePatch, type BusyVoice } from "@/app/balancer/mix/pickup-voice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { cn } from "@/lib/utils";
import type {
  CustomGame,
  CustomGameListItem,
  MixVoiceChannel,
  MixVoiceOptions,
  MixVoicePatch,
} from "@/services/custom-game.service";
import type { DiscordVoicePermission } from "@/types/discord.types";

/** Radix refuses an empty item value, and a channel id is always digits. */
const NONE = "none";

/** One lobby's or the mix's own row: whose voice on the left, the picks beside it. */
const ROW_CLASS = "flex items-center gap-2";
const LABEL_CLASS = "w-18 shrink-0 text-caption text-[color:var(--aqt-fg-muted)]";

/**
 * One voice pick. Everything a host needs to judge a voice is in its list:
 * whether another mix is already in it, and whether the bot can use it at all.
 */
function VoiceSelect({
  ariaLabel,
  value,
  channels,
  busy,
  disabled,
  onChange,
}: Readonly<{
  ariaLabel: string;
  value: string | null;
  channels: MixVoiceChannel[];
  busy: Map<string, BusyVoice>;
  disabled: boolean;
  onChange: (channelId: string | null) => void;
}>) {
  const t = useTranslations("mixes.voice");
  // A voice the mix saved and the category no longer lists -- moved out, or
  // renamed into a general one. Dropping it from the list would silently clear
  // a pick the host made, so it stays, labelled for what it is.
  const outside = value != null && !channels.some((channel) => channel.id === value);

  return (
    <Select
      value={value ?? NONE}
      disabled={disabled}
      onValueChange={(next) => onChange(next === NONE ? null : next)}
    >
      <SelectTrigger size="sm" aria-label={ariaLabel} className="min-w-0 flex-1">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{t("none")}</SelectItem>
        {outside && value != null ? (
          <SelectItem value={value}>{t("outsideCategory")}</SelectItem>
        ) : null}
        {channels.map((channel) => {
          const taken = busy.get(channel.id);
          return (
            <SelectItem
              key={channel.id}
              value={channel.id}
              // Discord would refuse the move: no point letting it be picked.
              disabled={(channel.missing_permissions ?? []).length > 0}
            >
              {channel.name}
              {taken ? (
                <span className={cn(CAPTION_CLASS, "ml-1.5")}>
                  {t("busy", { mix: taken.gameName, letter: lobbyLetter(taken.lobbyIndex) })}
                </span>
              ) : null}
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

/** A permission the bot lacks: the refusal said in the danger text, not a boxed callout. */
function MissingAlert({ permissions }: Readonly<{ permissions: DiscordVoicePermission[] }>) {
  const t = useTranslations("mixes.voice");
  return (
    <p role="alert" className="text-caption text-[color:var(--aqt-rose-text)]">
      {t("missing", { permissions: permissions.map((name) => t(`permission.${name}`)).join(", ") })}
    </p>
  );
}

/**
 * Where this mix's players sit in Discord: one general voice everybody waits
 * in, and two team voices per lobby the bot moves them between. Picked once;
 * the moves themselves are a menu on each lobby's card (`LobbyVoiceMenu`).
 *
 * The picks are the mix's own, but what may be picked is the workspace's: only
 * the voices of its configured category (`Settings → Discord`) are listed, and
 * a permission the bot lacks disables the voice and the move alike -- the
 * server would refuse that move anyway, so the missing permission is named
 * here, on the lobby it concerns.
 */
export function PickupVoiceSettings({
  game,
  games,
  options,
  optionsLoading,
  saving,
  onSave,
}: Readonly<{
  game: CustomGame;
  /** Every mix of the workspace: which team voices the other open ones hold. */
  games: CustomGameListItem[];
  options: MixVoiceOptions | undefined;
  optionsLoading: boolean;
  saving: boolean;
  onSave: (patch: MixVoicePatch) => void;
}>) {
  const t = useTranslations("mixes.voice");
  if (options == null) return null;
  if (options.category_id == null) {
    return <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("notConfigured")}</p>;
  }
  const busy = busyVoices(games, game.id);
  const multi = game.lobby_count > 1;
  const disabled = saving || optionsLoading;
  // The category's gaps and the general voice's touch every lobby; a team
  // voice's own gaps are said on its lobby's row.
  const shared = voiceBlocker(options, [game.general_voice_channel_id]);

  return (
    <div className="flex flex-col gap-2">
      {options.error ? <p className="text-caption text-[color:var(--aqt-amber)]">{t("unreachable")}</p> : null}
      {shared.length > 0 ? <MissingAlert permissions={shared} /> : null}
      <div className={ROW_CLASS}>
        <span className={LABEL_CLASS}>{t("generalShort")}</span>
        <VoiceSelect
          ariaLabel={t("general")}
          value={game.general_voice_channel_id}
          channels={options.general}
          busy={busy}
          disabled={disabled}
          onChange={(channelId) => onSave(voicePatch(game, { general: channelId }))}
        />
      </div>
      {game.lobbies.map((lobby) => {
        const letter = lobbyLetter(lobby.lobby_index);
        const picks = [lobby.team1_voice_channel_id, lobby.team2_voice_channel_id];
        const missing = voiceBlocker(options, picks).filter((permission) => !shared.includes(permission));
        return (
          <div
            key={lobby.lobby_index}
            role="group"
            aria-label={multi ? t("lobby", { letter }) : t("teams")}
            className="flex flex-col gap-1"
          >
            <div className={ROW_CLASS}>
              <span className={LABEL_CLASS}>{multi ? t("lobby", { letter }) : t("teams")}</span>
              {([1, 2] as const).map((team) => (
                <VoiceSelect
                  key={team}
                  // One lobby, one "Team 1"; several, and the accessible name has to say which lobby it belongs to.
                  ariaLabel={multi ? t("teamInLobby", { n: team, letter }) : t("team", { n: team })}
                  value={picks[team - 1]}
                  channels={options.team}
                  busy={busy}
                  disabled={disabled}
                  onChange={(channelId) =>
                    onSave(voicePatch(game, { lobbyIndex: lobby.lobby_index, team, channelId }))
                  }
                />
              ))}
            </div>
            {missing.length > 0 ? <MissingAlert permissions={missing} /> : null}
          </div>
        );
      })}
    </div>
  );
}
