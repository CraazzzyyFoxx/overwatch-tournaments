import { Suspense } from "react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS } from "@/components/site/PageHero";
import { LEDE_CLASS, SectionStack } from "@/components/site/open-layout";
import { buildSiteRouteMetadata } from "@/lib/site/route-metadata";
import { cn } from "@/lib/utils";
import { ClosingCta } from "./_components/ClosingCta";
import { CommunityProof, CommunityProofSkeleton } from "./_components/CommunityProof";
import { CreateForm } from "./_components/CreateForm";
import { DomainsSection, DomainsSkeleton } from "./_components/DomainsSection";
import { FeatureTour } from "./_components/FeatureTour";
import { FIRST_TOURNAMENT_PICTURE } from "./_components/first-tournament";
import { HeroSteps } from "./_components/HeroSteps";
import { OrganizerFaq } from "./_components/OrganizerFaq";
import { RailMarks } from "./_components/RailMarks";

export function generateMetadata(): Promise<Metadata> {
  return buildSiteRouteMetadata({
    titleKey: "getWorkspace.metaTitle",
    descriptionKey: "getWorkspace.metaDescription",
    image: "/get-workspace/og"
  });
}

/**
 * The organizer page: what the platform gives a community and the form that creates one. It opens the way a
 * community's own page does, over a picture, because that page is what the form makes.
 *
 * The communities and the domains section read the API, so each sits behind its own Suspense boundary; everything
 * else is static copy.
 */
export default async function GetWorkspacePage() {
  const t = await getTranslations("getWorkspace");

  return (
    <SectionStack className="gap-[clamp(48px,5vw,72px)]">
      <div className="grid gap-[clamp(28px,3vw,40px)] md:pt-5">
        <ObjectBackdrop src={FIRST_TOURNAMENT_PICTURE} />
        <CreateForm
          marks={
            <Suspense fallback={null}>
              <RailMarks />
            </Suspense>
          }
        >
          <h1 className={cn(OBJECT_TITLE_CLASS, "text-balance")}>{t("hero.title")}</h1>
          <p className={cn(LEDE_CLASS, "mt-3")}>{t("hero.lede")}</p>
        </CreateForm>
        <HeroSteps
          label={t("hero.stepsLabel")}
          steps={(["create", "discord", "verify"] as const).map((step) => ({
            title: t(`hero.steps.${step}.title`),
            text: t(`hero.steps.${step}.text`)
          }))}
        />
      </div>

      <Suspense fallback={<CommunityProofSkeleton />}>
        <CommunityProof />
      </Suspense>

      <FeatureTour />

      <Suspense fallback={<DomainsSkeleton />}>
        <DomainsSection />
      </Suspense>

      <OrganizerFaq />

      <ClosingCta />
    </SectionStack>
  );
}
