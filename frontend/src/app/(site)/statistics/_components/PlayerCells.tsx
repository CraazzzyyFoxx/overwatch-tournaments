import { PlayerAvatar } from "@/components/PlayerAvatar";
import PlayerName from "@/components/PlayerName";
import { PlaceBadge } from "@/components/ui/place-badge";
import type { PersonDisplay } from "@/types/user.types";
import { TableCell } from "@craazzzyyfoxx/admin-kit/ui/table";

/** How a row of either board opens: the place, a medal for the first three, and the player. */
export function PlayerCells({
  row
}: Readonly<{ row: { rank: number; display: PersonDisplay; avatar_url: string | null } }>) {
  return (
    <>
      <TableCell className="h-13 py-0 pl-3.5 pr-2">
        {row.rank <= 3 ? (
          <PlaceBadge place={row.rank} />
        ) : (
          <span className="aqt-tnum text-[color:var(--aqt-fg-faint)]">#{row.rank}</span>
        )}
      </TableCell>
      <TableCell className="h-13 w-full max-w-0 py-0 pl-0 pr-3">
        <span className="flex min-w-0 items-center gap-3">
          <PlayerAvatar user={{ name: row.display.name, avatar_url: row.avatar_url }} size={32} />
          <PlayerName display={row.display} className="text-body text-[color:var(--aqt-fg)]" />
        </span>
      </TableCell>
    </>
  );
}
