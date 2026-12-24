"use client";

import React, { useState, useTransition } from "react";
import { Tabs } from "@/components/ui/tabs";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import UserProfileTabList, { type TabBadges } from "@/app/(site)/users/components/tabs/UserProfileTabList";
import { PROFILE_GAME_BOUND_PARAMS } from "@/app/(site)/users/components/shared/profile-games";
import { useGameBoundParams } from "@/components/workspace/scope-pill-store";
import { useStuck } from "@/hooks/useStuck";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { cn } from "@/lib/utils";

interface UserTabsClientProps {
  activeTab: string;
  children: React.ReactNode;
  badges?: TabBadges;
  /** The player has a ladder tab; one opened by link shows even without. */
  showLadder?: boolean;
  playerId?: number;
  sessionsVisible?: boolean;
}

const UserTabsClient = ({
  activeTab,
  children,
  badges,
  showLadder = false,
  playerId,
  sessionsVisible
}: UserTabsClientProps) => {
  const { status, user } = useAuthProfile();
  const own = playerId != null && status === "authenticated" && user?.primaryLinkedPlayer?.playerId === playerId;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();
  const [value, setValue] = useState(activeTab);
  useGameBoundParams(PROFILE_GAME_BOUND_PARAMS);
  const [stuckRef, stuck] = useStuck();

  // The server's tab wins once it changes (Back/Forward, a link). Adjusted
  // during render, so the previous tab is never painted first.
  const [syncedTab, setSyncedTab] = useState(activeTab);
  if (activeTab !== syncedTab) {
    setSyncedTab(activeTab);
    setValue(activeTab);
  }

  const onValueChange = (tab: string) => {
    setValue(tab);

    const nextSearchParams = new URLSearchParams(searchParams || undefined);
    nextSearchParams.set("tab", tab);
    if (tab !== "sessions") nextSearchParams.delete("day");

    startTransition(() => {
      router.push(`${pathname}?${nextSearchParams.toString()}`);
    });
  };

  return (
    <Tabs value={value} onValueChange={onValueChange}>
      <div ref={stuckRef} aria-hidden />
      {/* The negative gutter must mirror the (site) container's responsive padding (`px-4 md:px-6 xl:px-10`). `pt-3` is
          breathing room under the top bar once stuck; the negative margin cancels it plus most of the page's gap. */}
      <div
        data-pinned=""
        className={cn(
          "sticky top-[var(--aqt-header-h)] z-40 -mx-4 -mt-3 px-4 pt-3 transition-colors md:-mx-6 md:-mt-7 md:px-6 xl:-mx-10 xl:px-10",
          stuck && "bg-[color:var(--aqt-bg)]"
        )}
      >
        <UserProfileTabList
          badges={badges}
          showLadder={showLadder || value === "ladder"}
          showSessions={showLadder && (own || sessionsVisible === true)}
        />
      </div>
      {/* A tab's sticky rails stop under this bar, not under the site header alone: the bar ends 3rem (`pt-3` and the
          36px tab row) below the header, and the rails keep the cards' 14px gap from it. */}
      <div className="pt-6 [--aqt-sticky-top:calc(var(--aqt-header-h)_+_3.875rem)]">{children}</div>
    </Tabs>
  );
};

export default UserTabsClient;
