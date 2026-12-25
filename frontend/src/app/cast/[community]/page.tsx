import { cache } from "react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { CastPanel } from "@/components/cast/panel/CastPanel";
import { MissingPage } from "@/components/site/MissingPage";
import { isNotFoundError } from "@/lib/api/error";
import workspaceService from "@/services/workspace.service";
import type { Workspace } from "@/types/workspace.types";

/** The segment is shared with the scenes, which name the community by id; the panel is addressed by slug. */
type PageProps = Readonly<{ params: Promise<{ community: string }> }>;

/** Cached so the metadata and the page resolve the slug with one read. */
const resolveWorkspace = cache(async (slug: string): Promise<Workspace | null> => {
  try {
    return await workspaceService.getBySlug(slug);
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { community: slug } = await params;
  const [workspace, t] = await Promise.all([resolveWorkspace(slug), getTranslations("cast.panel")]);
  return {
    title: workspace ? t("title", { name: workspace.name }) : undefined,
    robots: { index: false, follow: false }
  };
}

export default async function CastPanelPage({ params }: PageProps) {
  const { community: slug } = await params;
  const workspace = await resolveWorkspace(slug);
  if (!workspace) return <MissingPage skeleton={null} />;
  return (
    <CastPanel
      community={{
        id: workspace.id,
        slug: workspace.slug,
        name: workspace.name,
        iconUrl: workspace.icon_url,
        color: workspace.branding_enabled ? workspace.brand_primary : null
      }}
    />
  );
}
