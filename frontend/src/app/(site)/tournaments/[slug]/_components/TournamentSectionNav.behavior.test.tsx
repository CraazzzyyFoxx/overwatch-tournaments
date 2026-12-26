import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";

import TournamentSectionNav from "./TournamentSectionNav";

vi.mock("next/navigation", () => ({
  usePathname: () => "/tournaments/anak-cup",
  useRouter: () => ({ prefetch: () => {} })
}));

function streamTab(liveStreams: number) {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <TournamentSectionNav tournamentId="anak-cup" status="live" hasStreams liveStreams={liveStreams} />
    </NextIntlClientProvider>
  );
  const [, attributes, content] = /<a\b([^>]*href="\/tournaments\/anak-cup\/stream"[^>]*)>(.*?)<\/a>/.exec(html)!;
  return { name: /aria-label="([^"]*)"/.exec(attributes)?.[1], text: content.replace(/<[^>]*>/g, "") };
}

describe("the Stream tab's live count", () => {
  it("stands beside the label and is spelled out in the tab's name", () => {
    expect(streamTab(11)).toEqual({ name: "Streams, 11 live", text: "Streams11" });
  });

  it("is absent at zero", () => {
    expect(streamTab(0)).toEqual({ name: undefined, text: "Streams" });
  });
});
