import type { MessageKeys, Messages, NestedKeyOf } from "next-intl";
import type {
  PickBanCondition,
  PickBanConditionContext,
  PickBanKind
} from "@/types/tournament.types";
import type { CatalogueItem } from "../ItemToggles";

type Rules = Messages["pickBan"]["rules"];
type Translate = (
  key: MessageKeys<Rules, NestedKeyOf<Rules>>,
  values?: Record<string, string | number>
) => string;
const comparisons = {
  "==": "eq",
  "!=": "ne",
  ">=": "ge",
  ">": "gt",
  "<=": "le",
  "<": "lt"
} as const;

/** Describe the actual predicate, including its values, not the name of its editor. */
export function describeCondition(
  condition: PickBanCondition,
  t: Translate,
  context: PickBanConditionContext = "round",
  kind: PickBanKind = "map",
  catalogue: readonly CatalogueItem[] = []
): string {
  function describe(node: PickBanCondition): string {
    if ("AND" in node || "OR" in node) {
      const op = "AND" in node ? "AND" : "OR";
      const children = "AND" in node ? node.AND : node.OR;
      if (!children.length) return t(op === "AND" ? "condition.always" : "condition.never");
      if (op === "AND" && children.length === 2) {
        const map = children.find((child) => "type" in child && child.type === "map_index");
        const series = children.find((child) => "type" in child && child.type === "best_of");
        if (
          map &&
          series &&
          "params" in series &&
          series.params?.op === "==" &&
          typeof series.params.value === "number"
        ) {
          return t("condition.inSeries", { maps: describe(map), n: series.params.value });
        }
      }
      return children
        .map((child) => {
          const text = describe(child);
          return (op === "AND" && "OR" in child) || (op === "OR" && "AND" in child)
            ? `(${text})`
            : text;
        })
        .join(` ${t(op === "AND" ? "condition.and" : "condition.or")} `);
    }
    if ("NOT" in node) {
      const text = describe(node.NOT);
      return t("condition.not", {
        value: "AND" in node.NOT || "OR" in node.NOT ? `(${text})` : text
      });
    }
    if (!("type" in node)) return t(context === "round" ? "condition.everyMap" : "anything");
    const p = node.params ?? {};
    switch (node.type) {
      case "map_index":
      case "best_of": {
        const op = comparisons[String(p.op) as keyof typeof comparisons];
        if (!op || typeof p.value !== "number") return t("condition.incomplete");
        return t(`condition.${node.type}.${op}`, { n: p.value });
      }
      case "is_last_map":
        return t("condition.lastMap");
      case "target_role_match":
        return t("leaf.target_role_match");
      case "item_group":
        return t("condition.groups", {
          values: Array.isArray(p.groups) ? p.groups.join(", ") : "—"
        });
      case "item_in":
        return t(`condition.list.${kind}`, {
          values: Array.isArray(p.item_ids)
            ? p.item_ids
                .map((id) => catalogue.find((item) => item.id === id)?.name ?? `#${id}`)
                .join(", ")
            : "—"
        });
      case "banned_by":
      case "picked_by":
      case "group_picked_by":
      case "group_banned_by": {
        const by = p.by,
          scope = p.scope;
        if (
          (by !== "self" && by !== "opponent" && by !== "any") ||
          (scope !== "round" && scope !== "previous_round" && scope !== "series")
        )
          return t("condition.incomplete");
        return t(`condition.${node.type}.${kind}`, {
          who: t(`condition.by.${by}`),
          when: t(`condition.scope.${scope}`, { n: Number(p.rounds ?? 1) })
        });
      }
      default:
        return t("leafUnknown");
    }
  }
  return describe(condition);
}
