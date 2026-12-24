import { describe, expect, it } from "vitest";

import { buildSceneCollection } from "./scene-collection";
import { castSceneOfObsName } from "./scenes";

describe.each(["ru", "en"] as const)("the OBS scene collection (%s)", (locale) => {
  const collection = buildSceneCollection({
    origin: "https://owt.example",
    workspaceId: 3,
    communityName: "GNC",
    locale
  });
  const byName = new Map(collection.sources.map((source) => [source.name, source]));
  const itemsOf = (scene: string) => {
    const settings = byName.get(scene)?.settings;
    return settings && "items" in settings ? settings.items : [];
  };

  it("opens on the match and lists our five scenes in the panel's order", () => {
    const order = collection.scene_order.map(({ name }) => name);
    expect(order.map(castSceneOfObsName)).toEqual(["match", "rosters", "bans", "bracket", "pause"]);
    expect(collection.current_scene).toBe(order[0]);
    expect(collection.current_program_scene).toBe(order[0]);
    for (const name of order) expect(byName.get(name)?.id).toBe("scene");
  });

  it("gives every source its own name and every scene item a source to find", () => {
    expect(byName.size).toBe(collection.sources.length);
    for (const { name } of collection.scene_order) {
      const items = itemsOf(name);
      expect(items.length).toBeGreaterThan(0);
      expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
      for (const item of items) expect(byName.has(item.name)).toBe(true);
    }
  });

  it("shows each scene from its own address, allowed to switch scenes", () => {
    const urls = collection.scene_order.map(({ name }) => {
      const settings = byName.get(itemsOf(name).at(-1)?.name ?? "")?.settings;
      if (!settings || !("url" in settings)) throw new Error(`${name} has no browser source on top`);
      expect(settings.webpage_control_level).toBe(4);
      return settings.url;
    });
    expect(urls).toEqual(
      ["match", "rosters", "bans", "bracket", "pause"].map((scene) => `https://owt.example/cast/3/${scene}`)
    );
  });

  it("puts the game under the match graphics", () => {
    const [bottom] = itemsOf(collection.current_scene);
    expect(byName.get(bottom.name)?.id).toBe("game_capture");
  });
});
