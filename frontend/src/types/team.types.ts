import type { Narrow, Schema } from "@/types/api";
import { Tournament } from "@/types/tournament.types";

export type Player = Schema<"tournament.PlayerRead">;

export type Team = Narrow<Schema<"tournament.TeamRead">, { tournament: Tournament | null }>;
