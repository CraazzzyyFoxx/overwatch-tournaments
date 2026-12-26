import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import en from "./messages/en.json";
import ru from "./messages/ru.json";

/**
 * A refusal names itself in Python (`Refusal("grid_in_use", …, count=n)`, `shared.core.errors`) and is worded here
 * (`adminErrors.grid_in_use`). Nothing but this scan of the Python source ties the two: a code without a text would
 * reach the organizer as "the data has changed", a text asking for a value the server does not send as a raw key.
 */
const BACKEND = join(import.meta.dirname, "..", "..", "..", "backend");
const SKIP = new Set(["tests", "testing", "migrations", "scripts", "htmlcov", "graft", "__pycache__", "node_modules"]);

/**
 * The places whose code is not spelled in the call, and how the source spells the codes they can send. The codes an
 * error class carries are read off every place that raises it.
 */
const COMPUTED: Record<string, RegExp> = {
  "app-service/src/services/workspace/service.py: detail": /\bdetail(?:: str = |=)"(workspace_\w+_limit_reached)"/g,
  "identity-service/src/services/auth.py: REAUTH_REQUIRED": /\bREAUTH_REQUIRED = "(\w+)"/g,
  "shared/services/team_format.py: exc.code": /\bTeamFormatError\(\s*"(\w+)"/g,
  "tournament-service/src/services/admin/stage/crud.py: exc.code": /\bPoolError\(\s*"(\w+)"/g,
  "tournament-service/src/services/encounter/pick_ban_action.py: issues[0]": /\bissues\.append\("(\w+)"\)/g,
  "tournament-service/src/services/encounter/room_control.py: code": /\b(?:code =|else) "(pick_ban_\w+)"/g
};

function pythonSources(dir: string): { path: string; source: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || SKIP.has(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pythonSources(path);
    return entry.name.endsWith(".py")
      ? [{ path: relative(BACKEND, path).replaceAll("\\", "/"), source: readFileSync(path, "utf8") }]
      : [];
  });
}

const SOURCES = pythonSources(BACKEND);
const spelledBy = (pattern: RegExp) =>
  SOURCES.flatMap(({ source }) => [...source.matchAll(pattern)].map(([, code]) => code));

/** The `COMPUTED` places the source really has. */
const computed: string[] = [];

/** `code → the names of the values every place that raises it sends`. */
function refusals(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const { path, source } of SOURCES) {
    for (const match of source.matchAll(/(?<!class )\bRefusal\(\s*(?:"([a-z0-9_]+)"(?=\s*,)|([^\s,]+))/g)) {
      let depth = 0;
      let end = match.index + "Refusal".length;
      do {
        if (source[end] === "(") depth += 1;
        if (source[end] === ")") depth -= 1;
        end += 1;
      } while (depth > 0);
      // Without its strings the call has no other `name=` than its own keywords.
      const call = source.slice(match.index, end).replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
      const sent = new Set([...call.matchAll(/[,(]\s*(\w+)=(?!=)/g)].map(([, name]) => name));
      const place = `${path}: ${match[2]}`;
      if (!match[1]) computed.push(place);
      for (const code of match[1] ? [match[1]] : COMPUTED[place] ? spelledBy(COMPUTED[place]) : []) {
        const known = found.get(code);
        found.set(code, known ? new Set([...known].filter((name) => sent.has(name))) : sent);
      }
    }
  }
  return found;
}

const SENT = refusals();

it("knows the codes of every place that computes one", () => {
  expect(computed.sort()).toEqual(Object.keys(COMPUTED).sort());
  expect(Object.keys(COMPUTED).filter((place) => spelledBy(COMPUTED[place]).length === 0)).toEqual([]);
});

describe.each([
  ["en", en.adminErrors as Record<string, string>],
  ["ru", ru.adminErrors as Record<string, string>]
])("adminErrors (%s)", (locale, texts) => {
  it("words every refusal the backend names", () => {
    expect(SENT.size).toBeGreaterThan(0);
    expect([...SENT.keys()].filter((code) => !texts[code])).toEqual([]);
  });

  it("asks only for values the backend sends", () => {
    const failures: string[] = [];
    const t = createTranslator({
      locale,
      messages: { adminErrors: texts },
      namespace: "adminErrors",
      onError: (error) => failures.push(error.message)
    });
    for (const [code, sent] of SENT) t(code, Object.fromEntries([...sent].map((name) => [name, 1])));
    expect(failures).toEqual([]);
  });
});
