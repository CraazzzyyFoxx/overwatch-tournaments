import type { ReactNode } from "react";

import { buildSiteRouteMetadata } from "@/lib/site/route-metadata";

export const generateMetadata = () =>
  buildSiteRouteMetadata({ titleKey: "mixes.title", descriptionKey: "mixes.meta.description" });

export default function MixLayout({ children }: Readonly<{ children: ReactNode }>) {
  return children;
}
