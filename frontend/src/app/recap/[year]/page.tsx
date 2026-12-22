import type { Metadata } from "next";
import { notFound } from "next/navigation";

import RecapExperience from "./RecapExperience";
import { parseQuery, parseYear } from "./format";

type RecapPageProps = {
  params: Promise<{ year: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// Static on purpose: the page is shared in Discord by its community link, and a link preview must never carry
// anyone's numbers. The story itself is fetched in the browser with the viewer's own session.
export async function generateMetadata({ params }: Readonly<RecapPageProps>): Promise<Metadata> {
  const year = parseYear((await params).year);
  if (year === null) return {};
  const title = `Итоги ${year}`;
  const description = "Год в турнирах и миксах: цифры, герои, награды и главные моменты.";
  return { title, description, openGraph: { title, description, type: "website" } };
}

export default async function RecapPage({ params, searchParams }: Readonly<RecapPageProps>) {
  const year = parseYear((await params).year);
  if (year === null) notFound();
  return <RecapExperience year={year} initial={parseQuery(await searchParams)} />;
}
