import type { components } from "@/types/api.generated";

export type { components };

/** Schema by OpenAPI component name, e.g. `Schema<"stats.AchievementRead">`. */
export type Schema<K extends keyof components["schemas"]> = components["schemas"][K];
