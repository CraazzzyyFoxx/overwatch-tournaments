"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";

import { targetClass } from "@/components/cast/panel/CastButton";
import { CopyRow } from "@/components/cast/panel/CopyRow";
import { SetupStep } from "@/components/cast/panel/SetupStep";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

import {
  canEditOverwatchSettings,
  lowerOverwatchInterface,
  OVERWATCH_FILE,
  OVERWATCH_LINE,
  OVERWATCH_SECTION,
  restoreOverwatchInterface,
  type SettingsResult
} from "./settings-file";

const TEXT = "text-body text-[color:var(--aqt-fg-muted)] wrap-anywhere";

const ACTIONS = {
  apply: { run: lowerOverwatchInterface, written: "applied", unchanged: "alreadyApplied" },
  restore: { run: restoreOverwatchInterface, written: "restored", unchanged: "alreadyRestored" }
} as const;
type Action = keyof typeof ACTIONS;

/** Moves the game's interface out from under our graphics. Rendered after a press, so `window` is there. */
export default function InterfaceSetup() {
  const t = useTranslations("cast.panel.setup.game");
  return (
    <SetupStep title={t("title")} text={t("why")}>
      {canEditOverwatchSettings() ? <ByButton /> : <ByHand />}
    </SetupStep>
  );
}

function ByButton() {
  const t = useTranslations("cast.panel.setup.game");
  const [working, setWorking] = useState<Action | null>(null);
  const [last, setLast] = useState<{ action: Action; result: Exclude<SettingsResult, "cancelled"> } | null>(null);

  const run = async (action: Action) => {
    setWorking(action);
    setLast(null);
    const result = await ACTIONS[action].run();
    setWorking(null);
    if (result !== "cancelled") setLast({ action, result });
  };
  const fine = last?.result === "written" || last?.result === "unchanged";
  const status = (action: Action, result: Exclude<SettingsResult, "cancelled">) =>
    result === "written" || result === "unchanged" ? ACTIONS[action][result] : result;

  return (
    <div className="space-y-3">
      <p className={TEXT}>{t("auto", { file: t("path") })}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          className={targetClass}
          loading={working === "apply"}
          disabled={working !== null}
          onClick={() => void run("apply")}
        >
          {t("apply")}
        </Button>
        <Button
          variant="outline"
          className={targetClass}
          loading={working === "restore"}
          disabled={working !== null}
          onClick={() => void run("restore")}
        >
          {t("restore")}
        </Button>
      </div>
      {/* Always there: a screen reader only tells of a change inside a region it already knows. */}
      <p role="status" className={cn("text-body wrap-anywhere", last && !fine && "text-danger")}>
        {last ? t(`status.${status(last.action, last.result)}`, { file: OVERWATCH_FILE }) : null}
      </p>
      <Collapsible className="space-y-3">
        <CollapsibleTrigger asChild>
          <Button variant="outline" className={cn(targetClass, "group/trigger w-full justify-between")}>
            {t("manual")}
            <ChevronDown aria-hidden className={triggerChevronClass} />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ByHand />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function ByHand() {
  const t = useTranslations("cast.panel.setup.game");
  return (
    <div className="space-y-3">
      <p className={TEXT}>{t("text", { file: t("path"), section: OVERWATCH_SECTION })}</p>
      <CopyRow value={OVERWATCH_LINE} what={t("line")} />
    </div>
  );
}
