"use client";

import { useState } from "react";
import { Check, ClipboardCopy } from "lucide-react";
import { useTranslations } from "next-intl";

import CharacterBansBoard from "@/components/pick-ban/CharacterBansBoard";
import { lobbyCopyText } from "@/components/pick-ban/pick-ban-model";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import type { SlotProps } from "../../types";

/**
 * The Overwatch `pregameCharacterBans` slot: the bans have to be set up in the game lobby before the map starts, so
 * the board says so and a button puts the merged list, in the game's role order, on the clipboard.
 */
export default function PregameCharacterBans(props: Readonly<SlotProps["pregameCharacterBans"]>) {
  const t = useTranslations("pickBan.room");
  const tCommon = useTranslations("common");
  const [copied, setCopied] = useState(false);
  const { banned, actions } = props.board;

  const groupLabel = (group: string | null) => {
    if (group == null) return t("heroBans.roleUnknown");
    // A class code is catalog data; only a code that has a localized word gets one.
    const key = `roles.${group}` as "roles.tank";
    return tCommon.has(key) ? tCommon(key) : group;
  };

  return (
    <CharacterBansBoard
      {...props}
      title={t("heroBans.eyebrow")}
      hint={[
        t("heroBans.hint"),
        actions.some((entry) => entry.action === "protect") && t("heroBans.hintProtected")
      ]
        .filter(Boolean)
        .join(" ")}
      action={
        banned.length > 0 ? (
          <Button
            variant="outline"
            onClick={() => {
              void navigator.clipboard?.writeText(lobbyCopyText(banned, groupLabel));
              setCopied(true);
            }}
          >
            {copied ? <Check aria-hidden /> : <ClipboardCopy aria-hidden />}
            {copied ? t("heroBans.copied") : t("heroBans.copy")}
          </Button>
        ) : null
      }
    />
  );
}
