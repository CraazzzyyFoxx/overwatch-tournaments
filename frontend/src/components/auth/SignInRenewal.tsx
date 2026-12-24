"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { isExpiredOrNearExpiry } from "@/lib/auth/jwt";
import { getAccessTokenCookie, refreshAccessToken } from "@/lib/auth/tokens";
import { useAuthProfileStore } from "@/stores/auth-profile.store";

type SignInRenewalProps = {
  /** The page's own skeleton: to the visitor it is one longer load. */
  skeleton: ReactNode;
  /** What stands there when the sign-in is over, or the server has nothing for the visitor either. */
  children: ReactNode;
};

/**
 * Renews the visitor's access token and has the server render the route again, as them. `MissingPage` decides who gets
 * it. It asks once for a sign-in status, so an answer that brings it back leaves the visitor with `children`, never in
 * a loop, and a sign-in that comes back later is still followed.
 */
export function SignInRenewal({ skeleton, children }: Readonly<SignInRenewalProps>) {
  const router = useRouter();
  const status = useAuthProfileStore((state) => state.status);
  const [asked, setAsked] = useState(false);
  const [asking, startAsking] = useTransition();

  useEffect(() => {
    // On a page load `AuthBootstrap` renews the token anyway. This is the second try when that failed, and the first in
    // a tab that slept past its token.
    if (status === "idle" || status === "loading") return;

    let left = false;
    void (async () => {
      const token = await getAccessTokenCookie();
      const outcome = isExpiredOrNearExpiry(token) ? (await refreshAccessToken()).status : "refreshed";
      if (left) return;
      setAsked(true);
      if (outcome === "refreshed") startAsking(() => router.refresh());
    })();
    return () => {
      left = true;
    };
  }, [router, status]);

  return asked && !asking ? children : skeleton;
}
