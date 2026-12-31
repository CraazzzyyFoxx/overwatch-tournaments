import generated from "./lobby-code.generated.json";
import { MATCH_NUMBER, MODES, mapKey } from "./text";

/** The language of the game: it takes a paste in no other. */
export type GameLanguage = keyof typeof generated.texts;

/** The text to paste into the lobby of a match; without `mapSet` it plays every map, and the host picks one in the lobby. */
export function lobbyCode(
  language: GameLanguage,
  encounterId: number,
  mapName: string | null
): { text: string; mapSet: boolean } {
  const maps: Readonly<Record<string, string>> = generated.maps[language];
  const key = mapName === null ? "" : mapKey(mapName);
  const mapSet = Object.hasOwn(maps, key);
  return {
    text: generated.texts[language]
      .replace(MODES, () => (mapSet ? maps[key] : generated.anyMap[language]))
      .replace(MATCH_NUMBER, String(encounterId)),
    mapSet
  };
}
