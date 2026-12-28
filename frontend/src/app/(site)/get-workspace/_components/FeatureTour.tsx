import { getTranslations } from "next-intl/server";

import { MoreLink, Section, SectionHead } from "@/components/site/open-layout";
import { OrganizerTabs } from "@/components/site/OrganizerTabs";

const TITLE_ID = "gw-feat-title";

/**
 * What the platform does for an organizer, in the order a tournament happens. `shot` is a real capture, `docs` sets the
 * feature up.
 */
const GROUPS = [
  {
    key: "entries",
    features: [
      { key: "form", shot: "/showcase/admin-form.webp", docs: "/docs/organizers/registration" },
      { key: "registration", shot: "/showcase/registration.webp", docs: "/docs/organizers/registration" },
      { key: "entries", shot: "/showcase/admin-registrations.webp", docs: "/docs/organizers/registration" }
    ]
  },
  {
    key: "teams",
    features: [
      { key: "balancer", shot: "/showcase/balancer.webp", docs: "/docs/organizers/team-formation" },
      { key: "draft", shot: "/showcase/draft.webp", docs: "/docs/organizers/draft" }
    ]
  },
  {
    key: "matches",
    features: [
      { key: "stages", shot: "/showcase/admin-bracket.webp", docs: "/docs/organizers/brackets" },
      { key: "bracket", shot: "/showcase/bracket.webp", docs: "/docs/organizers/brackets" },
      { key: "mapStats", shot: "/showcase/map-stats.webp", docs: "/docs/organizers/logs" }
    ]
  },
  {
    key: "community",
    features: [
      { key: "mixes", shot: "/showcase/mixes.webp", docs: "/docs/organizers/mixes" },
      { key: "roles", shot: "/showcase/roles.webp", docs: "/docs/organizers/roles" },
      { key: "api", shot: "/showcase/api-keys.webp", docs: "/docs/dev/api" }
    ]
  }
] as const;

/** Every feature of the platform in one list, each with its screenshot and docs article. */
export async function FeatureTour() {
  const t = await getTranslations("getWorkspace.features");

  return (
    <Section labelledBy={TITLE_ID}>
      <SectionHead title={t("title")} titleId={TITLE_ID} aside={<MoreLink href="/docs">{t("docs")}</MoreLink>} />
      <OrganizerTabs
        // What a tournament is recognised by; the list still starts where the work does.
        initial="bracket"
        labelledBy={TITLE_ID}
        howTo={t("howTo")}
        groups={GROUPS.map((group) => ({
          title: t(`groups.${group.key}`),
          tabs: group.features.map(({ key, shot, docs }) => ({
            key,
            title: t(`items.${key}.title`),
            text: t(`items.${key}.text`),
            alt: t(`items.${key}.alt`),
            src: shot,
            href: docs
          }))
        }))}
      />
    </Section>
  );
}
