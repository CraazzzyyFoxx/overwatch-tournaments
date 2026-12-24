import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";

import { SignInRenewal } from "@/components/auth/SignInRenewal";
import { NotFoundView } from "@/components/NotFoundView";
import { getAccessToken, getRefreshToken } from "@/lib/auth/cookies";
import { isExpiredOrNearExpiry } from "@/lib/auth/jwt";

/**
 * What a page renders for an API 404 on something that can be hidden: a tournament, its matches and maps, a community.
 *
 * The access token lives minutes and only the browser can renew it, so after a break the server reads the page as a
 * guest's and an organizer's own hidden tournament is "not found". A visitor with a session but no live token gets it
 * renewed and the page read again, behind the page's own `skeleton`; for everyone else this is `notFound()`.
 */
export async function MissingPage({ skeleton }: Readonly<{ skeleton: ReactNode }>) {
  const store = await cookies();
  if (!getRefreshToken(store) || !isExpiredOrNearExpiry(getAccessToken(store), 0)) notFound();
  return (
    <SignInRenewal skeleton={skeleton}>
      <NotFoundView />
    </SignInRenewal>
  );
}
