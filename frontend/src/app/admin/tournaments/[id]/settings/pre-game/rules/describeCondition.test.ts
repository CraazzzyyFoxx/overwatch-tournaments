import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import { describeCondition } from "./describeCondition";

const t = createTranslator({ locale: "en", messages: en, namespace: "pickBan.rules" });
const tr = createTranslator({ locale: "ru", messages: ru, namespace: "pickBan.rules" });
const map = (op: string, value: number) => ({ type: "map_index", params: { op, value } });

describe("closed order conditions", () => {
  it("names the common orders in the organizer's vocabulary", () => {
    expect(describeCondition({}, tr)).toBe("Каждая карта");
    expect(describeCondition(map("==", 1), tr)).toBe("Карта 1");
    expect(describeCondition(map(">=", 2), tr)).toBe("Карта 2 и дальше");
    expect(describeCondition({ type: "best_of", params: { op: "==", value: 1 } }, tr)).toBe(
      "Серия Bo1"
    );
    expect(describeCondition({ type: "is_last_map", params: {} }, tr)).toBe("Последняя карта");
    expect(
      describeCondition(
        { AND: [map(">=", 3), { type: "best_of", params: { op: "==", value: 5 } }] },
        tr
      )
    ).toBe("Карта 3 и дальше, если серия Bo5");
  });
  it("preserves the meaning of comparison operators, conjunctions, alternatives and negation", () => {
    const condition = { AND: [map(">", 2), { OR: [map("<=", 5), { NOT: map("!=", 7) }] }] };
    expect(describeCondition(condition, t)).toBe(
      "After map 2 and (Through map 5 or Exclude: Any map except map 7)"
    );
    expect(describeCondition(map("<", 3), t)).toBe("Before map 3");
  });
  it("names game items, roles and target constraints", () => {
    expect(
      describeCondition({ type: "item_group", params: { groups: ["tank", "support"] } }, t)
    ).toContain("tank, support");
    expect(
      describeCondition({ type: "item_in", params: { item_ids: [4, 9] } }, t, "item", "map", [
        { id: 4, name: "Dorado", group: null, imageSrc: null }
      ])
    ).toBe("Maps: Dorado, #9");
    expect(describeCondition({ type: "target_role_match", params: {} }, t)).toBe(
      "Matches the player's role"
    );
  });
  it.each([
    ["banned_by", "Heroes banned by this team"],
    ["picked_by", "Heroes picked by this team"],
    ["group_picked_by", "Heroes in a role picked by this team"],
    ["group_banned_by", "Heroes in a role banned by this team"]
  ])("describes %s including who and how far back", (type, phrase) => {
    expect(
      describeCondition(
        { type, params: { by: "self", scope: "previous_round", rounds: 2 } },
        t,
        "item",
        "hero"
      )
    ).toBe(`${phrase} in the previous 2 maps`);
  });
});
