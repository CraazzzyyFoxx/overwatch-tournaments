"use client";

import { useTranslations } from "next-intl";

import Image from "@/components/ui/image";
import type { TournamentSponsor } from "@/types/tournament.types";

/** Who backs the tournament, under its name on every section: the header is the same height on all of them. */
export function SponsorStrip({ sponsors }: Readonly<{ sponsors: readonly TournamentSponsor[] }>) {
  const t = useTranslations("tournamentDetail.sponsors");
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1">
      <h2 className="text-caption text-[color:var(--aqt-fg-muted)]">{t("title")}</h2>
      <ul className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1">
        {sponsors.map((sponsor) => (
          <li key={sponsor.id} className="min-w-0">
            {sponsor.url ? (
              <a
                href={sponsor.url}
                target="_blank"
                rel="sponsored noopener noreferrer"
                className="flex min-h-10 items-center rounded-xs transition-colors hover:text-[color:var(--aqt-teal)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
              >
                <SponsorMark sponsor={sponsor} />
              </a>
            ) : (
              <span className="flex min-h-10 items-center">
                <SponsorMark sponsor={sponsor} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SponsorMark({ sponsor }: Readonly<{ sponsor: TournamentSponsor }>) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {sponsor.logo_url ? (
        <Image
          src={sponsor.logo_url}
          alt={sponsor.name}
          title={sponsor.name}
          width={160}
          height={32}
          className="h-8 w-auto max-w-40 object-contain"
        />
      ) : (
        <span className="min-w-0 text-ui font-semibold wrap-break-word">{sponsor.name}</span>
      )}
      {sponsor.label ? (
        <span className="min-w-0 text-caption wrap-break-word text-[color:var(--aqt-fg-muted)]">
          {sponsor.label}
        </span>
      ) : null}
    </span>
  );
}
