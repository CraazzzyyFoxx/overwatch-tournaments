"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useCommandState } from "cmdk";
import { Settings2, UserCog, type LucideIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@craazzzyyfoxx/admin-kit/ui/command";
import {
  adminNavItemSearchValue,
  adminRouteAccessOptions,
  type AdminNavGroup,
} from "@/components/admin/admin-navigation";
import {
  tournamentSettingTarget,
  visibleAccountSettings,
  visibleTournamentSettings,
  type AccountSettingEntry,
  type TournamentSettingEntry,
} from "@/components/admin/settings-search";
import { useHubTournamentQuery } from "@/app/admin/tournaments/[id]/hubQueries";
import { SETTINGS_SECTION_LABEL_KEYS } from "@/app/admin/tournaments/[id]/settings/settings-sections";
import { useTabAccess } from "@/app/admin/tournaments/[id]/sub-tabs";
import { usePermissions } from "@/hooks/usePermissions";
import { revealSetting, type SettingAnchor } from "@/lib/reveal-setting";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useWorkspaceStore } from "@/stores/workspace.store";

interface AdminCommandPaletteProps {
  groups: AdminNavGroup[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The reader picked an entry: what it opens must not stay behind the menu this palette was opened from. */
  onPicked: () => void;
}

/**
 * Announces how many entries the current query matched. cmdk filters internally,
 * so the count only exists in command state — without this, a screen reader
 * hears nothing when the visible list shrinks to two entries.
 */
function ResultCountAnnouncer() {
  const t = useTranslations("adminShell.commandPalette");
  const count = useCommandState((state) => state.filtered.count);
  const search = useCommandState((state) => state.search);

  return (
    <div role="status" aria-live="polite" className="sr-only">
      {search ? t("resultCount", { count, search }) : t("available", { count })}
    </div>
  );
}

/** Asks the page's unsaved-changes guard, which only watches link clicks. `false`: it stopped us and shows its prompt. */
function mayLeaveFor(href: string): boolean {
  let allowed = false;
  const link = document.createElement("a");
  link.href = href;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    allowed = true;
  });
  document.body.append(link);
  link.click();
  link.remove();
  return allowed;
}

/** One settings row: its own label, then the section it is in. */
function SettingItem({
  entry,
  section,
  icon: Icon,
  onSelect,
}: Readonly<{
  entry: TournamentSettingEntry | AccountSettingEntry;
  section: string;
  icon: LucideIcon;
  onSelect: () => void;
}>) {
  const t = useTranslations();
  const label = t(entry.label as never);

  return (
    <CommandItem value={adminNavItemSearchValue(label, { aliases: [section, entry.words] })} onSelect={onSelect}>
      <Icon aria-hidden className="size-4 text-muted-foreground" />
      <span>
        {label}
        <span className="text-muted-foreground">
          <span aria-hidden> · </span>
          {section}
        </span>
      </span>
    </CommandItem>
  );
}

/** Its own component, so the tournament is read only while the palette is open inside one. */
function TournamentSettingsGroup({
  tournamentId,
  onPick,
}: Readonly<{ tournamentId: number; onPick: (href: string, anchor?: SettingAnchor) => void }>) {
  const t = useTranslations("adminShell.commandPalette");
  const tSections = useTranslations("adminTournament.settings.sections");
  const pathname = usePathname();
  const search = useSearchParams();
  const { canAccessPermission } = usePermissions();
  const { data: tournament } = useHubTournamentQuery(tournamentId);
  const access = useTabAccess(tournament);
  if (!tournament) return null;

  const entries = visibleTournamentSettings(tournament, access, (permission) =>
    canAccessPermission(permission, tournament.workspace_id),
  );
  if (entries.length === 0) return null;

  return (
    <CommandGroup heading={t("tournamentSettings")}>
      {entries.map((entry) => (
        <SettingItem
          key={entry.label}
          entry={entry}
          section={tSections(SETTINGS_SECTION_LABEL_KEYS[entry.section])}
          icon={Settings2}
          onSelect={() => {
            const { href, anchor } = tournamentSettingTarget(entry, tournament, { pathname, search });
            onPick(href, anchor);
          }}
        />
      ))}
    </CommandGroup>
  );
}

export function AdminCommandPalette({ groups, open, onOpenChange, onPicked }: Readonly<AdminCommandPaletteProps>) {
  const t = useTranslations("adminShell");
  const tUi = useTranslations("kit.ui");
  const tTabs = useTranslations("accountSettings.tabs");
  const router = useRouter();
  // From the path: `/admin/workspaces/[id]` has an `id` param too.
  const tournamentId = usePathname().match(/^\/admin\/tournaments\/(\d+)(?:\/|$)/)?.[1];
  const { canAccessAdminRoute, canUseCapability, isSuperuser } = usePermissions();
  const currentWorkspaceId = useWorkspaceStore((s) => s.currentWorkspaceId);
  const openAccountSettings = useAccountSettingsModalStore((s) => s.open);

  const handleSelect = useCallback(
    (href: string, anchor?: SettingAnchor) => {
      onOpenChange(false);
      onPicked();
      if (mayLeaveFor(href)) router.push(href);
      // Also when the prompt holds us: "discard" opens this same address, and the row is waited for there.
      if (anchor) revealSetting(anchor);
    },
    [router, onOpenChange, onPicked],
  );

  // A view is a route of its own, and one entry's views can carry different
  // gates than the entry (Access mixes global-RBAC, workspace-admin and
  // superuser-only sections). Gating each against the same route table the
  // layout guard reads keeps the palette from offering an Unauthorized wall.
  const viewEntries = groups.flatMap((group) =>
    group.items.flatMap((item) =>
      (item.views ?? [])
        .filter((view) =>
          canAccessAdminRoute(
            adminRouteAccessOptions(view.href.split("?")[0], currentWorkspaceId),
          ),
        )
        .map((view) => ({ item, view })),
    ),
  );

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={tUi("commandPalette")}
      description={t("commandPalette.search")}
      showCloseButton={false}
    >
      <CommandInput aria-label={t("commandPalette.search")} placeholder={t("commandPalette.searchPlaceholder")} />
      <ResultCountAnnouncer />
      <CommandList>
        <CommandEmpty>{t("commandPalette.noMatch")}</CommandEmpty>
        {groups.map((group) => (
          <CommandGroup key={group.title || "primary"} heading={group.title ? t(group.title as never) : t("nav.overview")}>
            {group.items.map((item) => (
              <CommandItem
                key={item.href}
                value={adminNavItemSearchValue(t(item.title as never), item)}
                onSelect={() => handleSelect(item.href)}
              >
                <item.icon aria-hidden className="size-4 text-muted-foreground" />
                <span>{t(item.title as never)}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        {/* Views of the multi-view screens. Collapsing five sidebar entries
            into one browser would otherwise make "standings" unfindable: the
            page it lives on is called Matches. */}
        {viewEntries.length > 0 ? (
          <CommandGroup heading={t("commandPalette.views")}>
            {viewEntries.map(({ item, view }) => (
              <CommandItem
                key={view.href}
                value={adminNavItemSearchValue(t(item.title as never), { aliases: [t(view.label as never)] })}
                onSelect={() => handleSelect(view.href)}
              >
                <item.icon aria-hidden className="size-4 text-muted-foreground" />
                <span>
                  {t(item.title as never)}
                  <span aria-hidden className="text-muted-foreground"> · </span>
                  {t(view.label as never)}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {tournamentId ? (
          <TournamentSettingsGroup tournamentId={Number(tournamentId)} onPick={handleSelect} />
        ) : null}
        <CommandGroup heading={t("commandPalette.accountSettings")}>
          {visibleAccountSettings(isSuperuser, canUseCapability).map((entry) => (
            <SettingItem
              key={entry.label}
              entry={entry}
              section={tTabs(entry.tab)}
              icon={UserCog}
              onSelect={() => {
                onOpenChange(false);
                onPicked();
                openAccountSettings(entry.tab);
                if (entry.group) revealSetting({ group: entry.group, row: entry.row });
              }}
            />
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

export function useCommandPalette() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // A pick could swap the account dialog's section and drop what is typed in it.
      if (useAccountSettingsModalStore.getState().isOpen) return;
      const target = e.target as HTMLElement | null;
      const typing = target?.matches?.("input, textarea") || target?.isContentEditable;

      // "/" when not focused on an input
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !typing && !e.defaultPrevented) {
        e.preventDefault();
        setOpen(true);
      }

      // Ctrl+K / Cmd+K, by the key and not the letter: on a Russian layout it types "л".
      if (e.code !== "KeyK" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      // Another text field keeps its own Ctrl+K; the palette's field closes it, though cmdk has handled the key by then.
      if (!open && (typing || e.defaultPrevented)) return;
      e.preventDefault();
      setOpen(!open);
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  return { open, setOpen };
}
