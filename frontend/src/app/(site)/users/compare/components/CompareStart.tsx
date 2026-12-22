"use client";

import { useTranslations } from "next-intl";

import { PlayerAvatar } from "@/components/PlayerAvatar";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useFavoritePlayers } from "@/hooks/useFavoritePlayers";
import { canonicalDisplay } from "@/lib/player";

/** Before a player is chosen: what the page does, and a tap on the viewer or one of their favorites to start. */
export default function CompareStart({ onPick }: Readonly<{ onPick: (userId: number) => void }>) {
  const t = useTranslations();
  const { user } = useAuthProfile();
  const { favoritePlayers } = useFavoritePlayers();
  const me = user?.primaryLinkedPlayer;
  const players = [
    ...(me ? [{ id: me.playerId, name: me.playerName, avatar_url: user.avatarUrl ?? null }] : []),
    ...favoritePlayers.filter((player) => player.id !== me?.playerId)
  ];

  return (
    <div className="flex flex-col items-center gap-6 py-14 text-center">
      <p className="text-ui text-[color:var(--aqt-fg-muted)]">
        {t("users.compare.selectUserPrompt")}
      </p>
      {players.length > 0 ? (
        <ul className="flex max-w-3xl flex-wrap justify-center gap-2.5">
          {players.map((player) => (
            <li key={player.id}>
              <Button
                variant="outline"
                onClick={() => onPick(player.id)}
                className="h-12 gap-2.5 rounded-xl pl-2 pr-4"
              >
                <PlayerAvatar
                  user={{ name: player.name, avatar_url: player.avatar_url ?? null }}
                  size={32}
                />
                {canonicalDisplay(player.name).name}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
