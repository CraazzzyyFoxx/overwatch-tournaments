import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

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

function pythonSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || SKIP.has(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pythonSources(path);
    return entry.name.endsWith(".py") ? [readFileSync(path, "utf8")] : [];
  });
}

/** `code → the names of the values every place that raises it sends`. */
function refusals(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const source of pythonSources(BACKEND)) {
    for (const match of source.matchAll(/\bRefusal\(\s*"([a-z0-9_]+)"/g)) {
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
      const known = found.get(match[1]);
      found.set(match[1], known ? new Set([...known].filter((name) => sent.has(name))) : sent);
    }
  }
  return found;
}

const SENT = refusals();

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
