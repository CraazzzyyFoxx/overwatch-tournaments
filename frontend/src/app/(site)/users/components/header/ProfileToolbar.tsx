"use client";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { useTranslations } from "next-intl";
import { GitCompare } from "lucide-react";

import SharePlayerCard, { type ShareCardData } from "@/app/(site)/users/components/header/SharePlayerCard";
import { StreamOverlay } from "@/app/(site)/users/components/header/StreamOverlay";
import { AddToCalendarMenu } from "@/components/AddToCalendarMenu";
import FavoriteStarButton from "@/components/FavoriteStarButton";
import { RecapEntryProfileLink } from "@/components/recap/RecapEntryProfileLink";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

interface ProfileToolbarProps {
  /** Player data used to render the shareable card. */
  card: ShareCardData;
  /** Id of the player this toolbar belongs to, for the favorite star and the Compare subject. */
  playerId: number;
  /** The player's profile address: their calendar feed sits under it. */
  profilePath: string;
}

/**
 * Header toolbar for the player profile. Share opens the player-card dialog
 * (copy image / download PNG / copy link — design-book §6/§9); Compare opens
 * the players-compare page with this player preselected as the subject; the star toggles this player in the
 * visitor's favorites (account-scoped, `FavoriteStarButton`/`useFavoritePlayers`).
 */
const ProfileToolbar = ({ card, playerId, profilePath }: ProfileToolbarProps) => {
  const t = useTranslations();

  return (
    <div className="flex flex-wrap items-center gap-2">
      <RecapEntryProfileLink playerId={playerId} />
      <SharePlayerCard card={card} />
      <StreamOverlay playerId={playerId} />
      <Button asChild variant="outline" size="sm">
        <HoverPrefetchLink
          href={{ pathname: "/users/compare", query: { user_id: playerId } }}
          aria-label={t("users.profile.toolbar.comparePlayers")}
        >
          <GitCompare aria-hidden />
          {t("users.profile.toolbar.compare")}
        </HoverPrefetchLink>
      </Button>
      <AddToCalendarMenu pagePath={profilePath} size="sm" />
      <FavoriteStarButton playerId={playerId} size="sm" className="h-8 w-8" />
    </div>
  );
};

export default ProfileToolbar;
