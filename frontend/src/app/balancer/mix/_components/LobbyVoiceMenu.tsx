"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Headphones, Settings2, Split, Undo2 } from "lucide-react";

import { CAPTION_CLASS, lobbyLetter } from "@/app/balancer/mix/pickup-chrome";
import { lobbyVoice } from "@/app/balancer/mix/pickup-voice";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { cn } from "@/lib/utils";
import type { CustomGame, CustomGameLobby, MixVoiceOptions } from "@/services/custom-game.service";

/** Whether the lobby has teams on screen: without them there is nobody to split, only people to bring back. */
function hasTeams({ state }: CustomGameLobby): boolean {
  return state === "ready" || state === "pregame" || state === "live";
}

/**
 * Moving people between Discord voices, one button on each lobby: its teams into their own voices and back to the
 * general one, or every lobby's at once. Start match already splits the lobby server-side, so by hand it is mostly the
 * way back, and that stays open whatever the lobby is doing.
 *
 * It names the mix and the lobby and asks first: it moves live people. Without a voice picked it says which one is
 * missing and leads to the settings; a community with no voice category shows no button at all.
 */
export function LobbyVoiceMenu({
  game,
  lobby,
  options,
  running,
  onMove,
  onReturn,
  onConfigure
}: Readonly<{
  game: CustomGame;
  lobby: CustomGameLobby;
  options: MixVoiceOptions | undefined;
  /** A move or a return is on its way: Discord takes one at a time. */
  running: boolean;
  /** One lobby, or every one (`null`). */
  onMove: (lobbyIndex: number | null) => void;
  onReturn: (lobbyIndex: number | null) => void;
  onConfigure: () => void;
}>) {
  const t = useTranslations("mixes.voice");
  const [asking, setAsking] = useState(false);
  // Kept after the dialog closes so its text does not flip during the close animation.
  const [ask, setAsk] = useState<{ kind: "move" | "return"; lobbyIndex: number | null }>({
    kind: "move",
    lobbyIndex: null
  });
  if (options?.category_id == null) return null;

  const mine = lobbyVoice(options, game, lobby);
  const every = game.lobbies.map((row) => lobbyVoice(options, game, row));
  const channels = [lobby.team1_voice_channel_id, lobby.team2_voice_channel_id].flatMap(
    (id) => options.team.find((channel) => channel.id === id)?.name ?? []
  );
  const problem = !mine.picked
    ? t("pickTeams")
    : game.general_voice_channel_id == null
      ? t("pickGeneral")
      : mine.missing.length > 0
        ? t("missing", { permissions: mine.missing.map((name) => t(`permission.${name}`)).join(", ") })
        : null;
  const item = (kind: "move" | "return", lobbyIndex: number | null, enabled: boolean, label: string) => (
    <DropdownMenuItem
      disabled={running || !enabled}
      onSelect={() => {
        setAsk({ kind, lobbyIndex });
        setAsking(true);
      }}
    >
      {kind === "move" ? <Split aria-hidden="true" /> : <Undo2 aria-hidden="true" />}
      {label}
    </DropdownMenuItem>
  );

  return (
    <>
      <DropdownMenu>
        <IconTooltip control label={t("title")}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-toolbar" aria-label={t("title")}>
              {running ? <Spinner /> : <Headphones aria-hidden="true" />}
            </Button>
          </DropdownMenuTrigger>
        </IconTooltip>
        <DropdownMenuContent align="end" className="max-w-72">
          {channels.length > 0 ? <p className={cn(CAPTION_CLASS, "px-2 pb-1 pt-1.5")}>{channels.join(", ")}</p> : null}
          {problem ? (
            <p className="px-2 pb-1.5 pt-1 text-caption text-[color:var(--aqt-amber)]">{problem}</p>
          ) : null}
          {item("move", lobby.lobby_index, mine.canMove && hasTeams(lobby), t("moveHere"))}
          {item("return", lobby.lobby_index, mine.canReturn, t("returnHere"))}
          {every.length > 1 ? (
            <>
              <DropdownMenuSeparator />
              {item("move", null, every.every((row) => row.canMove) && game.lobbies.some(hasTeams), t("moveAll"))}
              {item("return", null, every.every((row) => row.canReturn), t("returnAll"))}
            </>
          ) : null}
          {problem ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onConfigure}>
                <Settings2 aria-hidden="true" />
                {t("configure")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent={{
          title: t(ask.kind === "move" ? "confirm.moveTitle" : "confirm.returnTitle"),
          description: t("confirm.where", {
            mix: game.name,
            lobby:
              ask.lobbyIndex == null
                ? t("confirm.allLobbies")
                : t("lobby", { letter: lobbyLetter(ask.lobbyIndex) })
          }),
          confirmLabel: t(ask.kind),
          tone: "warning"
        }}
        onConfirm={() => {
          setAsking(false);
          (ask.kind === "move" ? onMove : onReturn)(ask.lobbyIndex);
        }}
      />
    </>
  );
}
