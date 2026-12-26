import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";

import { GUIDES, type GuideId } from "./nav";

const CONTENT = join(import.meta.dirname, "_content");

const articles = readdirSync(CONTENT, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".mdx"))
  .map((path) => ({ path, source: readFileSync(join(CONTENT, path), "utf8") }));

/** Read the same on a Russian screen: products, formats, a letter on a match card, our source in OBS. */
const SAME_IN_RUSSIAN = new Set(
  "5v5 role queue,A,F,L,W,Battle.net,BattleTag,Boosty,CSS,Discord,EN,FFA,Kacheli,MVP,OpenSkill + ML,RU,Riot ID,Steam,Twitch,VK,YouTube".split(",")
);

/** The message under a dotted key, or null when it is missing, a group, or needs values an article cannot give. */
function plainMessage(messages: object, key: string): string | null {
  const found = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);
  return typeof found === "string" && !/[{<]/.test(found) ? found : null;
}

describe("docs content", () => {
  // A missing file is not a build error: the article import is runtime-selected,
  // so a page registered in one language only crashes for readers of the other.
  it("every registered article has an MDX file in both locales", () => {
    const expected = (["ru", "en"] as const).flatMap((locale) =>
      (Object.keys(GUIDES) as GuideId[]).flatMap((guide) =>
        GUIDES[guide]
          .flatMap((group) => group.articles)
          .map((article) => `${locale}/${guide}/${article.slug}.mdx`),
      ),
    );
    expect(expected.filter((path) => !existsSync(join(CONTENT, path)))).toEqual([]);
  });

  it("names the interface only by keys both dictionaries have", () => {
    const broken = articles.flatMap(({ path, source }) =>
      [...source.matchAll(/<Ui\b([^>]*)>/g)]
        .map(([tag, props]) => ({ tag, key: /^ k="([^"]+)" \/$/.exec(props)?.[1] }))
        .filter(({ key }) => !key || plainMessage(ru, key) === null || plainMessage(en, key) === null)
        .map(({ tag }) => `${path}: ${tag}`),
    );
    expect(broken).toEqual([]);
  });

  // Typed by hand, a name stayed English for two months after its screen was translated.
  it("types no English name of the interface into a Russian article", () => {
    const typed = articles
      .filter(({ path }) => /^ru\/(organizers|players)\//.test(path))
      .flatMap(({ path, source }) =>
        [...source.matchAll(/\*\*(.+?)\*\*/g)]
          .map(([, bold]) => bold.replaceAll(/<Ui\b[^>]*>/g, ""))
          .filter((text) => !/[а-яё]/i.test(text))
          .flatMap((text) => text.split(/[→|/,]/).map((name) => name.trim()))
          .filter((name) => /[A-Z]/.test(name) && !SAME_IN_RUSSIAN.has(name))
          .map((name) => `${path}: ${name}`),
      );
    expect(typed).toEqual([]);
  });
});
