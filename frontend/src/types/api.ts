import type { components } from "@/types/api.generated";

export type { components };

/** Schema by OpenAPI component name, e.g. `Schema<"stats.AchievementRead">`. */
export type Schema<K extends keyof components["schemas"]> = components["schemas"][K];

/**
 * `Base` with some fields replaced by a narrower type, for a field the schema types wider than the server sends (a plain
 * `string` with a closed set of values). A field that may be absent stays so. A field the schema lacks, or a type it does
 * not allow, is a compile error.
 */
export type Narrow<Base, Fields extends { [K in keyof Fields]: K extends keyof Base ? Base[K] : never }> = {
  [K in keyof Base]: K extends keyof Fields ? Fields[K] : Base[K];
};
