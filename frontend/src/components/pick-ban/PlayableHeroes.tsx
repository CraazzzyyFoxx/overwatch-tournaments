"use client";

import { useState } from "react";
import { Check, ClipboardCopy } from "lucide-react";
import { useTranslations } from "next-intl";

import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import { useRoleCodeName } from "@/hooks/useRoleName";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import type { PickBanPlayableHeroes } from "@/types/tournament.types";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { characterClassOf, groupItemsByClass, lobbyCopyText } from "./pick-ban-model";
import type { PickBanItemLike } from "./PickBanGrid";

/**
 * The only heroes one map of the series is played with. The captains choose maps knowing them and set the lobby up by
 * them, so the block stands on every screen of that map and copies as a list.
 */
export function PlayableHeroes({
  limit,
  heroesById,
  characterClasses,
  draft = false,
  record = false
}: Readonly<{
  limit: PickBanPlayableHeroes;
  heroesById: Record<number, PickBanItemLike | undefined>;
  /** The order the classes are listed in. */
  characterClasses?: readonly string[];
  /** The room has not opened: the organizer can still change the list. */
  draft?: boolean;
  /** The map is behind: a line of the series' record, with no lobby left to set up. */
  record?: boolean;
}>) {
  const t = useTranslations("pickBan.room");
  const roleName = useRoleCodeName();
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const groups = groupItemsByClass(
    limit.item_ids.map((itemId) => {
      const item = heroesById[itemId];
      return {
        itemId,
        name: item?.name ?? t("hero.itemNumber", { id: itemId }),
        image_path: item?.image_path ?? null,
        group: characterClassOf(item)
      };
    }),
    characterClasses
  );
  const groupName = (group: string | null) =>
    group == null ? t("heroBans.roleUnknown") : roleName(group);
  const text = lobbyCopyText(groups, groupName);
  // The organizer may change the list after it was copied.
  const copied = copiedText === text;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
    } catch {
      notify.error(t("playable.copyFailed"));
    }
  }

  if (record) {
    return (
      <div data-playable-heroes={limit.round} className="flex flex-col gap-2">
        <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("playable.record")}</p>
        <div className="flex flex-wrap gap-1.5">
          {groups
            .flatMap((group) => group.items)
            .map((hero) => (
              <CatalogEntityImage key={hero.itemId} entity={hero} size={32} />
            ))}
        </div>
      </div>
    );
  }

  return (
    <section data-playable-heroes={limit.round} className="flex w-full min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="font-display text-title font-bold">
            {t("playable.title", { map: limit.round })}
          </h2>
          <p className="mt-1 text-body text-[color:var(--aqt-fg-muted)]">
            {t("playable.hint", { bans: String(limit.bans) })}
            {draft ? ` ${t("playable.draft")}` : null}
          </p>
        </div>
        <Button variant="outline" onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <ClipboardCopy aria-hidden />}
          {copied ? t("heroBans.copied") : t("heroBans.copy")}
        </Button>
      </div>
      {groups.map((group) => (
        <div key={group.group ?? ""}>
          {groups.length > 1 ? (
            <h3 className="mb-2 text-caption font-semibold">
              {groupName(group.group)}{" "}
              <span className="font-normal text-[color:var(--aqt-fg-muted)]">
                {group.items.length}
              </span>
            </h3>
          ) : null}
          <ul className="flex flex-wrap gap-y-3">
            {group.items.map((hero) => (
              <li key={hero.itemId} className="flex w-22 flex-col items-center gap-1.5">
                <CatalogEntityImage entity={hero} size={46} decorative />
                <span className="max-w-full text-center text-caption wrap-anywhere text-[color:var(--aqt-fg-muted)]">
                  {hero.name}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
