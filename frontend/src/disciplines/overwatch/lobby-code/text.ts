/** What the generator leaves in the text for the page to fill in. */
export const MATCH_NUMBER = "1234567";
export const MODES = "{{MODES}}";

/** A map's name without case, accents and punctuation: the catalog and the game write the same map differently. */
export const mapKey = (name: string): string =>
  name
    .normalize("NFD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, "");
