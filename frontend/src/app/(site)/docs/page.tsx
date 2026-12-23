import { getTranslations } from "next-intl/server";

import { cn } from "@/lib/utils";

import { DOC_CARDS, DOC_TITLE, DocCard, P } from "./mdx";
import { GUIDE_IDS } from "./nav";

export default async function DocsPage() {
  const t = await getTranslations("docs");
  return (
    <article className="max-w-4xl">
      <h1 className={DOC_TITLE}>{t("title")}</h1>
      <P>{t("lead")}</P>
      {/* From `md` to `lg` the guide list stands beside the text and leaves no room for three. */}
      <div className={cn(DOC_CARDS, "sm:max-md:grid-cols-3 lg:grid-cols-3")}>
        {GUIDE_IDS.map((id) => (
          <DocCard
            key={id}
            href={`/docs/${id}`}
            title={t(`sections.${id}.title`)}
            description={t(`sections.${id}.description`)}
          />
        ))}
      </div>
    </article>
  );
}
