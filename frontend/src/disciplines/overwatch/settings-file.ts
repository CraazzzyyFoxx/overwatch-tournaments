/** The game keeps this setting only in its file; it moves the spectator bar out from under our graphics. */
export const OVERWATCH_SECTION = "[Render.13]";
const KEY = "BroadcastMarginTop";
const LOWERED = '"0.500000"';
export const OVERWATCH_LINE = `${KEY} = ${LOWERED}`;
export const OVERWATCH_FILE = "Settings_v0.ini";

/** Where the file as it was before us is kept on this device. */
const COPY_KEY = "owt-overwatch-settings";

// ── the text ──────────────────────────────────────────────────────────────

const LINE = /[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g;
const SECTION = /^\[(.*)\]$/;
/** Everything up to the value, the value, and whatever ends the line, also after an empty value. */
const MARGIN = new RegExp(`^(\\s*${KEY}\\s*=[^\\S\\r\\n]*)(.*?)(\\s*)$`, "i");

const sectionName = (line: string) => SECTION.exec(line.trim())?.[1].replace(/\s/g, "").toLowerCase();
const OURS = sectionName(OVERWATCH_SECTION);

/** The file's lines with their endings, and the numbers of those that set the margin. */
function parse(text: string) {
  const lines = text.match(LINE) ?? [];
  const margins: number[] = [];
  let header = -1;
  let inside = false;
  lines.forEach((line, index) => {
    const name = sectionName(line);
    if (name !== undefined) {
      inside = name === OURS;
      if (inside && header === -1) header = index;
    } else if (inside && MARGIN.test(line)) margins.push(index);
  });
  return { lines, margins, header };
}

/** The margin the file sets, as it is written there; `null` without the line. */
export function overwatchMargin(text: string): string | null {
  const { lines, margins } = parse(text);
  return margins.length === 0 ? null : MARGIN.exec(lines[margins[0]])![2];
}

/** The same text with this margin, or without its line for `null`. Every other byte stays, a missing last line end too. */
export function withOverwatchMargin(text: string, value: string | null): string {
  const { lines, margins, header } = parse(text);
  const [first, ...copies] = margins;
  if (value === null || first !== undefined) {
    const gone = new Set(value === null ? margins : copies);
    const kept = lines
      .map((line, index) =>
        index === first ? line.replace(MARGIN, (_, before: string, _old, after: string) => before + value + after) : line
      )
      .filter((_, index) => !gone.has(index));
    const result = kept.join("");
    const openEnd = gone.has(lines.length - 1) && !/[\r\n]$/.test(text);
    return openEnd ? result.replace(/(?:\r\n|\r|\n)$/, "") : result;
  }

  const eol = /\r\n|\r|\n/.exec(text)?.[0] ?? "\r\n";
  const line = `${KEY} = ${value}`;
  if (header === -1) {
    const ended = text === "" || /[\r\n]$/.test(text);
    return `${text}${ended ? "" : eol}${OVERWATCH_SECTION}${eol}${line}${ended && text !== "" ? eol : ""}`;
  }
  const title = lines[header];
  lines[header] = /[\r\n]$/.test(title) ? `${title}${line}${eol}` : `${title}${eol}${line}`;
  return lines.join("");
}

// ── the file on the caster's disk ─────────────────────────────────────────

interface SettingsFileHandle {
  readonly name: string;
  getFile(): Promise<File>;
  requestPermission(options: { mode: "readwrite" }): Promise<PermissionState>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}

type PickerWindow = Window & {
  showOpenFilePicker?: (options: {
    id: string;
    startIn: "documents";
    types: { description: string; accept: Record<string, string[]> }[];
    excludeAcceptAllOption: boolean;
  }) => Promise<SettingsFileHandle[]>;
};

export type SettingsResult =
  | "written"
  /** The file is already as asked for; nothing was written. */
  | "unchanged"
  | "cancelled"
  | "wrongFile"
  | "permission"
  /** Not a text we can give back byte for byte. */
  | "unreadable"
  /** The game keeps the file to itself while it runs. */
  | "busy";

/** Chrome and Edge; an OBS dock is Chromium too, but it cannot open the picker. */
export function canEditOverwatchSettings(): boolean {
  return window.isSecureContext && "showOpenFilePicker" in window && !window.obsstudio;
}

function readCopy(): string | null {
  try {
    return localStorage.getItem(COPY_KEY);
  } catch {
    return null;
  }
}

function keepCopy(text: string) {
  try {
    localStorage.setItem(COPY_KEY, text);
  } catch {
    // Without it the way back still takes our line out.
  }
}

/** The file's text; `null` for one we could not give back byte for byte. */
async function readText(handle: SettingsFileHandle): Promise<string | null> {
  const bytes = await (await handle.getFile()).arrayBuffer();
  try {
    // `File.text()` would drop the BOM and replace what it cannot read.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    // Two bytes a letter: it reads as UTF-8 too, with a zero after every letter.
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

/** Lets the caster pick the file and changes its text. Call it from a press: the browser asks him, and only then. */
async function editSettings(
  edit: (text: string) => string,
  onWritten?: (before: string) => void
): Promise<SettingsResult> {
  let handle: SettingsFileHandle;
  try {
    [handle] = await (window as PickerWindow).showOpenFilePicker!({
      id: "overwatch-settings",
      startIn: "documents",
      types: [{ description: OVERWATCH_FILE, accept: { "text/plain": [".ini"] } }],
      excludeAcceptAllOption: false
    });
  } catch (error) {
    return error instanceof Error && error.name === "AbortError" ? "cancelled" : "permission";
  }
  if (handle.name.toLowerCase() !== OVERWATCH_FILE.toLowerCase()) return "wrongFile";

  try {
    let text = await readText(handle);
    if (text === null) return "unreadable";
    if (edit(text) === text) return "unchanged";
    if ((await handle.requestPermission({ mode: "readwrite" })) !== "granted") return "permission";
    // A game nobody closed may have saved its settings while the browser was asking.
    text = await readText(handle);
    if (text === null) return "unreadable";
    const next = edit(text);
    if (next === text) return "unchanged";
    const file = await handle.createWritable();
    await file.write(next);
    await file.close();
    onWritten?.(text);
    return "written";
  } catch (error) {
    return error instanceof Error && ["NotAllowedError", "SecurityError"].includes(error.name) ? "permission" : "busy";
  }
}

/** Moves the game's interface down. */
export function lowerOverwatchInterface(): Promise<SettingsResult> {
  return editSettings((text) => withOverwatchMargin(text, LOWERED), keepCopy);
}

/** Puts the line back as it was before us, and the whole file when nobody has changed it since. */
export function restoreOverwatchInterface(): Promise<SettingsResult> {
  return editSettings((text) => {
    // Changed since by somebody else, it is not ours to take back.
    if (overwatchMargin(text) !== LOWERED) return text;
    const original = readCopy();
    if (original === null) return withOverwatchMargin(text, null);
    if (text === withOverwatchMargin(original, LOWERED)) return original;
    return withOverwatchMargin(text, overwatchMargin(original));
  });
}
