/**
 * Compiles the lobby code of a match, src/disciplines/overwatch/lobby-code/owt.opy, to the text the game takes.
 *
 *   bun run gen:lobby-code                    writes lobby-code.generated.json beside the source
 *   bun run gen:lobby-code --test <directory> writes the builds for a test in the game instead
 *
 * The game reads a paste only in its own text language, hence the two texts. OverPy (GPL-3.0) is a tool here: Bun fetches
 * it for the run (`bun -i`), it is no dependency and is not shipped.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import overpy from "overpy@9.7.22";

import { MATCH_NUMBER, MODES, mapKey } from "../src/disciplines/overwatch/lobby-code/text.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "../src/disciplines/overwatch/lobby-code");
const LANGUAGES = ["ru-RU", "en-US"];

/** Names OverPy does not know, as the game itself wrote them into our logs. */
const NAMES = {
  "ru-RU": { aatlis: "Атлус", grimsvotn: "Гримсвотн", neonJunction: "НЕОНОВАЯ СТАНЦИЯ" },
  "en-US": { neonJunction: "NEON JUNCTION" }
};
/** The Russian game calls it by its English name. */
const SAME_IN_RUSSIAN = new Set(["blizzWorld"]);
/** A holiday look of a map that is in the list anyway. */
const HOLIDAY = /(Winter|Halloween|Lny)$/;

await overpy.readyPromise;
const source = readFileSync(join(HERE, "owt.opy"), "utf8");

const compile = async (code, language) => {
  const { result, encounteredWarnings, nbElements } = await overpy.compile(code, language, HERE, "owt.opy");
  const warnings = (encounteredWarnings ?? []).map((warning) => warning.message ?? String(warning));
  if (warnings.length > 0) throw new Error(`OverPy warns (${language}):\n${warnings.join("\n")}`);
  return { text: `${result.replaceAll("\r\n", "\n").trim()}\n`, elements: nbElements };
};

const once = (text, part, what) => {
  if (text.split(part).length !== 2) throw new Error(`Expected ${what} exactly once`);
};

/** The `modes { … }` block, from its indent to its closing brace. */
const modesOf = (text) => {
  const block = /^\tmodes\n\t\{\n[\s\S]*?\n\t\}$/m.exec(text)?.[0];
  if (!block) throw new Error("No modes block in the compiled text");
  return block;
};

const [settingsText] = /(?<=^settings )\{[\s\S]*?^\}/m.exec(source);
const { gamemodes } = JSON.parse(settingsText);

/** Every map of the modes the source plays: `[key of the page, OverPy's key, its mode]`. */
const maps = Object.entries(overpy.mapKw).flatMap(([id, map]) => {
  const mode = Object.keys(gamemodes).find((name) => map.gamemodes?.includes(name));
  return mode && !HOLIDAY.test(id) ? [[mapKey(map["en-US"]), id, mode]] : [];
});

const nameIn = (id, language) => {
  const map = overpy.mapKw[id];
  const name = NAMES[language][id] ?? map[language];
  return language === "en-US" || SAME_IN_RUSSIAN.has(id) || name !== map["en-US"] ? name : undefined;
};

/** The block that turns on the named maps only. OverPy writes a name it does not know in English: ours replaces it. */
const blockOf = async (ids, language) => {
  const only = {};
  for (const [, id, mode] of maps.filter(([, map]) => ids.includes(map))) {
    only[mode] ??= { ...gamemodes[mode], enabledMaps: [] };
    only[mode].enabledMaps.push(id);
  }
  const { text } = await compile(`settings ${JSON.stringify({ gamemodes: only })}\n`, language);
  let block = modesOf(text);
  for (const id of ids) {
    const written = overpy.mapKw[id][language] ?? overpy.mapKw[id]["en-US"];
    const line = new RegExp(`^(\\t+)${RegExp.escape(written)}$`, "m");
    if (!line.test(block)) throw new Error(`${written} is not in its own block (${language})`);
    block = block.replace(line, `$1${nameIn(id, language)}`);
  }
  return block;
};

const testDirectory = process.argv.includes("--test") ? process.argv[process.argv.indexOf("--test") + 1] : null;

if (testDirectory) {
  const set = (code, changes) =>
    Object.entries(changes).reduce((text, [macro, value]) => {
      const line = new RegExp(`^(macro ${macro} = )\\S+`, "m");
      if (!line.test(text)) throw new Error(`No macro ${macro}`);
      return text.replace(line, `$1${value}`);
    }, code);
  const builds = {
    "1-rows": [{ STATE: false, PAIRS: false, PROBE: true }, ["ilios"]],
    "2-state": [{ PAIRS: false, PROBE: true }, ["ilios"]],
    "3-full": [{ PROBE: true }, ["ilios"]],
    "4-quiet": [{ PROBE: true, QUIET: true }, ["ilios"]],
    "5-brake": [{ CALM_LOAD: 15, BUSY_LOAD: 20, FULL_LOAD: 30 }, ["ilios"]],
    "6-full-any-map": [{ PROBE: true }, null],
    "7-new-maps": [{ PROBE: true }, ["aatlis", "grimsvotn", "neonJunction"]]
  };
  for (const language of LANGUAGES) {
    mkdirSync(join(testDirectory, language), { recursive: true });
    for (const [name, [changes, ids]] of Object.entries(builds)) {
      const { text, elements } = await compile(set(source, changes), language);
      const block = ids && (await blockOf(ids, language));
      const built = block ? text.replace(modesOf(text), () => block) : text;
      writeFileSync(join(testDirectory, language, `${name}.txt`), built);
      console.log(`${language} ${name}: ${elements} elements, ${Math.round(built.length / 1024)} KB`);
    }
  }
} else {
  const texts = {};
  const anyMap = {};
  const blocks = {};
  for (const language of LANGUAGES) {
    const { text, elements } = await compile(source, language);
    once(text, MATCH_NUMBER, "the match number");
    anyMap[language] = modesOf(text);
    once(text, anyMap[language], "the modes block");
    texts[language] = text.replace(anyMap[language], () => MODES);
    blocks[language] = {};
    const unnamed = [];
    for (const [key, id] of maps) {
      if (nameIn(id, language) === undefined) unnamed.push(overpy.mapKw[id]["en-US"]);
      else blocks[language][key] = await blockOf([id], language);
    }
    console.log(`${language}: ${elements} elements, ${Object.keys(blocks[language]).length} maps`);
    if (unnamed.length > 0) console.log(`  the host picks these in the lobby, their name is unknown: ${unnamed.join(", ")}`);
  }
  const artifact = {
    _generated_by: "bun run gen:lobby-code",
    source_sha256: createHash("sha256").update(source).digest("hex"),
    texts,
    maps: blocks,
    anyMap
  };
  writeFileSync(join(HERE, "lobby-code.generated.json"), `${JSON.stringify(artifact, null, 2)}\n`);
}
