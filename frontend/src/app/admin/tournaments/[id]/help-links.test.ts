import { existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { HELP_LINKS, helpFor } from "./help-links";

const BASE = "/admin/tournaments/13";

describe("the article a hub page links to", () => {
  test("goes by the page under this tournament", () => {
    expect(helpFor(BASE, `${BASE}/teams/draft`)?.href).toBe("/docs/organizers/draft");
    expect(helpFor(BASE, `${BASE}/settings/registration`)?.topic).toBe("registration");
    expect(helpFor(BASE, `${BASE}/overview`)).toBeNull();
    expect(helpFor(BASE, "/admin/tournaments/133/teams/draft")).toBeNull();
  });

  test.each(HELP_LINKS.flatMap(({ href }) => ["ru", "en"].map((locale) => [locale, href])))(
    "has a written article in %s: %s",
    (locale, href) => {
      const file = join(process.cwd(), "src/app/(site)/docs/_content", locale, `${href.replace("/docs/", "")}.mdx`);
      expect(existsSync(file)).toBe(true);
    }
  );
});
