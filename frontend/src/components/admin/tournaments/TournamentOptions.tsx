"use client";

import { ComboboxCheck, ComboboxMeta } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { CommandGroup, CommandItem } from "@craazzzyyfoxx/admin-kit/ui/command";
import { useFormatter } from "@/lib/datetime/client";

type TournamentOption = { id: number; name: string; start_date: string | null };

/** The rows of a `Combobox` that picks a past tournament to take something from: its name and date. */
export function TournamentOptions({
  tournaments,
  value,
  onSelect
}: Readonly<{
  tournaments: readonly TournamentOption[];
  /** The chosen one, ticked; absent where a pick acts at once. */
  value?: number;
  onSelect: (id: number) => void;
}>) {
  const format = useFormatter();

  return (
    <CommandGroup>
      {tournaments.map((tournament) => (
        <CommandItem
          key={tournament.id}
          value={`${tournament.name} ${tournament.id}`}
          onSelect={() => onSelect(tournament.id)}
        >
          {/* Whole names: a series of tournaments differs only by the number at the end. */}
          <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
            {tournament.name}
            {tournament.start_date == null ? null : (
              <ComboboxMeta>
                {format.dateTime(new Date(tournament.start_date), { dateStyle: "medium", timeZone: "UTC" })}
              </ComboboxMeta>
            )}
          </span>
          {value === undefined ? null : <ComboboxCheck selected={value === tournament.id} />}
        </CommandItem>
      ))}
    </CommandGroup>
  );
}
