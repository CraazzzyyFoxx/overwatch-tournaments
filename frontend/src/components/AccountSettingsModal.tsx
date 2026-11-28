"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";

import { SETTINGS_TABS, useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import { useAuthProfileStore } from "@/stores/auth-profile.store";

const AccountSettingsDialog = dynamic(() => import("./account-settings/AccountSettingsDialog"), {
  ssr: false
});

/**
 * Always-mounted gate for the account settings dialog: it owns the
 * `?settings=` deep link and mounts the dialog (a lazy chunk) on the first
 * open, then keeps it mounted so the close animation still plays. A signed-out
 * visitor (e.g. from a Discord button) gets the login dialog instead, which
 * lands back on the same link.
 */
const AccountSettingsModal = () => {
  const isOpen = useAccountSettingsModalStore((state) => state.isOpen);
  const open = useAccountSettingsModalStore((state) => state.open);
  const openAuthModal = useAuthModalStore((state) => state.open);
  const authStatus = useAuthProfileStore((state) => state.status);
  const [hasOpened, setHasOpened] = useState(isOpen);
  if (isOpen && !hasOpened) setHasOpened(true);
  const searchParams = useSearchParams();
  const router = useRouter();

  useEffect(() => {
    // Auto-open modal if URL has ?settings=... parameter (e.g. returning from OAuth)
    const settingsTab = searchParams.get("settings");
    if (settingsTab === "api-keys") {
      router.replace("/admin/access/api-keys");
      return;
    }
    // Back-compat: the standalone "connections" tab was merged into the profile tab.
    // Keep stale bookmarks and in-flight OAuth `next` redirects working.
    const resolvedTab = settingsTab === "connections" ? "profile" : settingsTab;
    const matchedTab = SETTINGS_TABS.find((tab) => tab === resolvedTab);
    if (!matchedTab) return;
    // Wait for the session check: until then a signed-in user looks anonymous.
    // A failed check ("error") is retried on focus, so keep the link until it resolves.
    if (authStatus !== "authenticated" && authStatus !== "anonymous") return;

    const url = new URL(window.location.href);
    if (authStatus === "anonymous") {
      openAuthModal(`${url.pathname}${url.search}`);
    } else {
      open(matchedTab);
    }

    // Clean up URL without reloading
    url.searchParams.delete("settings");
    window.history.replaceState({}, "", url.toString());
  }, [searchParams, open, openAuthModal, authStatus, router]);

  return hasOpened ? <AccountSettingsDialog /> : null;
};

export default AccountSettingsModal;
