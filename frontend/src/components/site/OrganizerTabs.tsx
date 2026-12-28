"use client";

import { useState } from "react";

import { MoreLink } from "@/components/site/open-layout";
import Image from "@/components/ui/image";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";

export interface OrganizerTab {
  key: string;
  title: string;
  text: string;
  alt: string;
  src: string;
  /** The docs article that sets it up. */
  href: string;
}

/**
 * The organizer page's product tour: every feature in one list, grouped like the site's own menu, beside the picked
 * one's screenshot with what it does and its docs article under it. A phone turns the list into a strip over the
 * screenshot. Nothing turns by itself.
 */
export function OrganizerTabs({
  groups,
  initial,
  labelledBy,
  howTo
}: Readonly<{
  groups: readonly { title: string; tabs: readonly OrganizerTab[] }[];
  /** The key of the feature it opens on. */
  initial: string;
  labelledBy: string;
  howTo: string;
}>) {
  const tabs = groups.flatMap((group) => group.tabs);
  // The screenshot shown before stays under the new one until that has loaded.
  const [shown, setShown] = useState([initial]);
  const active = tabs.find((tab) => tab.key === shown.at(-1)) ?? tabs[0];

  return (
    <Tabs
      value={active.key}
      onValueChange={(key) => setShown([active.key, key])}
      orientation="vertical"
      className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-6 gap-y-3 lg:grid-cols-[13.5rem_minmax(0,1fr)]"
    >
      <TabsList
        variant="rail"
        aria-labelledby={labelledBy}
        className="max-lg:scroll-more max-lg:relative max-lg:-mx-4 max-lg:flex-row max-lg:gap-1.5 max-lg:overflow-x-auto max-lg:px-4 max-lg:[scrollbar-width:none] md:max-lg:-mx-6 md:max-lg:px-6 lg:gap-3.5"
      >
        {groups.map((group) => (
          <div key={group.title} role="presentation" className="max-lg:contents">
            <Eyebrow aria-hidden className="mb-1 block px-2.5 max-lg:hidden">
              {group.title}
            </Eyebrow>
            {group.tabs.map((tab) => (
              <TabsTrigger
                key={tab.key}
                value={tab.key}
                className="max-lg:w-auto max-lg:border max-lg:border-[color:var(--aqt-border-2)] max-lg:before:hidden"
              >
                {tab.title}
              </TabsTrigger>
            ))}
          </div>
        ))}
      </TabsList>
      <TabsContent value={active.key}>
        <div className="relative aspect-[1440/930] overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]">
          {[...new Set(shown)].map((key) => {
            const tab = tabs.find((item) => item.key === key) ?? active;
            return (
              <Image
                key={key}
                src={tab.src}
                alt={tab === active ? tab.alt : ""}
                fill
                sizes="(min-width: 1520px) 1200px, (min-width: 1024px) 78vw, 100vw"
                className="object-cover object-left-top"
              />
            );
          })}
        </div>
        <div className="mt-3 flex items-start justify-between gap-x-8 gap-y-1 max-sm:flex-col">
          {/* Room for the longest text, so the page below stays put. */}
          <p className="min-h-[4lh] max-w-[46rem] text-pretty text-body text-[color:var(--aqt-fg-muted)] sm:min-h-[2lh]">
            {active.text}
          </p>
          <MoreLink href={active.href} className="-mt-1 shrink-0">
            {howTo}
          </MoreLink>
        </div>
      </TabsContent>
    </Tabs>
  );
}
