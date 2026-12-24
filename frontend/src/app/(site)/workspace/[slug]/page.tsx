import { cache } from "react";
import type { Metadata } from "next";

import { CommunityPage, communityMetadata } from "../_components/CommunityPage";
import { MissingPage } from "@/components/site/MissingPage";
import workspaceService from "@/services/workspace.service";
import type { Workspace } from "@/types/workspace.types";

import Loading from "./loading";

/**
 * By slug under the switcher's visibility: a community's own page stays
 * reachable for its members while it is still `unverified` or hidden, and is a
 * 404 for everyone else. Cached so the metadata and the page itself resolve the
 * slug with one read.
 */
const resolveWorkspace = cache(async (slug: string): Promise<Workspace | null> => {
  try {
    return await workspaceService.getBySlug(slug);
  } catch {
    return null;
  }
});

export async function generateMetadata({
  params
}: Readonly<{ params: Promise<{ slug: string }> }>): Promise<Metadata> {
  const { slug } = await params;
  const workspace = await resolveWorkspace(slug);
  return workspace ? communityMetadata({ workspace, ownHost: false }) : {};
}

export default async function WorkspacePage({
  params,
  searchParams
}: Readonly<{
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ discipline?: string | string[] }>;
}>) {
  const [{ slug }, { discipline }] = await Promise.all([params, searchParams]);
  const workspace = await resolveWorkspace(slug);
  if (!workspace) return <MissingPage skeleton={<Loading />} />;
  return <CommunityPage workspace={workspace} ownHost={false} discipline={discipline} />;
}
