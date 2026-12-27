import type { CompareCardLayout } from "../types";

/** The cards two players are compared in on one hero, each with its stats in reading order. */
export const COMPARE_CARDS: CompareCardLayout = [
  [
    "fight",
    [
      "eliminations",
      "final_blows",
      "deaths",
      "assists",
      "kd",
      "kda",
      "fbe",
      "solo_kills",
      "objective_kills",
      "multikills",
      "multikill_best",
      "first_picks",
      "first_deaths",
      "support_kills",
      "environmental_kills",
      "environmental_deaths"
    ]
  ],
  [
    "damage",
    [
      "hero_damage_dealt",
      "all_damage_dealt",
      "barrier_damage_dealt",
      "damage_taken",
      "damage_blocked",
      "damage_delta",
      "damage_fb"
    ]
  ],
  [
    "accuracy",
    [
      "weapon_accuracy",
      "critical_hit_accuracy",
      "scoped_accuracy",
      "scoped_critical_hit_accuracy",
      "critical_hits",
      "scoped_critical_hit_kills",
      "shots_fired",
      "shots_hit",
      "shots_missed",
      "scoped_shots_fired",
      "scoped_shots_hit"
    ]
  ],
  ["healing", ["healing_dealt", "healing_received", "self_healing", "defensive_assists", "offensive_assists"]],
  ["ultimates", ["ultimates_earned", "ultimates_used", "ultimate_kills"]]
];
