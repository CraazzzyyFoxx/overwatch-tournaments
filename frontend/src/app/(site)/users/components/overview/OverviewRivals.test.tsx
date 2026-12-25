import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import messages from "@/i18n/messages/en.json";
import type { UserRival } from "@/types/user.types";
import OverviewRivals from "./OverviewRivals";

const rival = (user_id: number, canonical: string | null): UserRival => ({
  user_id,
  display: { name: `Rival ${user_id}`, tag: null, canonical, snapshot: null },
  avatar_url: null,
  maps: 10,
  kills: 27,
  deaths: 31
});

it("says both sides of the score in words and links only a rival with a profile", () => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages}>
      <OverviewRivals rivals={[rival(1, "Rival1#11"), rival(2, null)]} />
    </NextIntlClientProvider>
  );
  expect(html).toContain('aria-label="Killed this rival 27 times, died to them 31 times"');
  expect(html).toContain("10 maps");
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toContain("Rival 2");
});
