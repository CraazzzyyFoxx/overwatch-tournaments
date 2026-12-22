"use client";

import { useTranslations } from "next-intl";

import Image from "@/components/ui/image";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import type { TournamentSponsor } from "@/types/tournament.types";

/**
 * The sponsors along the hero's bottom edge. The ground is opaque: the hero's cover runs under it, and a logo on
 * somebody else's artwork cannot be read.
 */
export function SponsorStrip({ sponsors }: Readonly<{ sponsors: readonly TournamentSponsor[] }>) {
  const t = useTranslations("tournamentDetail.sponsors");
  return (
    <div className="flex flex-wrap items-center gap-x-9 gap-y-2 border-t border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] px-6 py-3 md:px-10">
      <Eyebrow as="h2">{t("title")}</Eyebrow>
      <ul className="flex min-w-0 flex-wrap items-center gap-x-9 gap-y-2">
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
        <span className="min-w-0 font-onest text-ui font-semibold wrap-break-word">
          {sponsor.name}
        </span>
      )}
      {sponsor.label ? (
        <span className="min-w-0 text-label wrap-break-word text-[color:var(--aqt-fg-muted)]">
          {sponsor.label}
        </span>
      ) : null}
    </span>
  );
}
