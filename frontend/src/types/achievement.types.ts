import type { Narrow, Schema } from "@/types/api";

export type AchievementCategory = "overall" | "hero" | "division" | "team" | "standing" | "match";
type AchievementScope = "global" | "tournament" | "match";

export type ConditionNode =
  | { AND: ConditionNode[] }
  | { OR: ConditionNode[] }
  | { NOT: ConditionNode }
  | { type: string; params: Record<string, unknown> };

export type Achievement = Narrow<
  Schema<"stats.AchievementRead">,
  { category: AchievementCategory | null; scope: AchievementScope | null; condition_tree: ConditionNode | null }
>;

/** The match an achievement was earned in and every participant of it, in slot order (`score` is `result?.score`/`team_facts.score`). */
export type AchievementMatchLink = Schema<"stats.AchievementMatchLink">;

export type AchievementRarity = Narrow<
  Schema<"stats.UserAchievementRead">,
  { category: AchievementCategory | null; scope: AchievementScope | null; condition_tree: ConditionNode | null }
>;

export type AchievementEarned = Schema<"stats.AchievementEarned">;
