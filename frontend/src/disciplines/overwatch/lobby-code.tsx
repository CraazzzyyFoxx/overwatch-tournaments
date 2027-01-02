"use client";

import { useId } from "react";
import { Copy } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card, CardContent } from "@craazzzyyfoxx/admin-kit/ui/card";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useLocalStorageState } from "@/hooks/useLocalStorageState";

import type { LobbyCodeProps } from "../types";
import { lobbyCode, type GameLanguage } from "./lobby-code/code";

/** Named in themselves: a player looks for the language his game speaks. */
const LANGUAGES: Readonly<Record<GameLanguage, string>> = { "ru-RU": "Русский", "en-US": "English" };

/** The Workshop code of the map the room is about to play, for whoever makes the lobby. */
export default function LobbyCode({ encounterId, mapName }: Readonly<LobbyCodeProps>) {
  const t = useTranslations("pickBan.room.lobbyCode");
  const ours: GameLanguage = useLocale() === "ru" ? "ru-RU" : "en-US";
  const [stored, setLanguage] = useLocalStorageState<GameLanguage>("owt-game-language", ours);
  // The storage may hold anything, and a language without a text would take the whole room down.
  const language = Object.hasOwn(LANGUAGES, stored) ? stored : ours;
  const { text, mapSet } = lobbyCode(language, encounterId, mapName);
  const labelId = useId();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      notify.success(t("copied"));
    } catch {
      notify.error(t("copyFailed"));
    }
  };
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 pt-6">
        <div className="min-w-0 space-y-1">
          <h2 className="font-display text-heading font-bold">{t("title")}</h2>
          <p className="text-body text-[color:var(--aqt-fg-muted)]">{t(mapSet ? "hint" : "hintNoMap")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span id={labelId} className="text-caption text-[color:var(--aqt-fg-muted)]">
            {t("language")}
          </span>
          <ToggleGroup
            value={language}
            onValueChange={(value) => {
              if (Object.hasOwn(LANGUAGES, value)) setLanguage(value as GameLanguage);
            }}
            aria-labelledby={labelId}
            variant="pill"
            size="sm"
          >
            {Object.entries(LANGUAGES).map(([value, label]) => (
              <ToggleGroupItem key={value} value={value}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Button type="button" onClick={() => void copy()}>
            <Copy aria-hidden />
            {t("copy")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
