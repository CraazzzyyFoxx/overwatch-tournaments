"use client";

import { useId, useState } from "react";
import { useNow, useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";

import { CAST_SCENE_KEYS } from "@/lib/cast/scenes";
import { clock } from "@/lib/format";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import type { CastObs, CastSceneKey, CastState } from "@/types/cast.types";

import { CastButton, targetClass } from "./CastButton";
import { useCastUpdate } from "./hooks";
import { sceneBlock, shownScene } from "./model";

const PAUSE_MINUTES = [3, 5, 10, 15, 20];

/** Which scene the stream shows. Only a press changes it, never the program. */
export function SceneControls({
  state,
  pauseUntil,
  obs,
  hasDraft
}: Readonly<{ state: CastState; pauseUntil: number | null; obs: CastObs | null; hasDraft: boolean }>) {
  const t = useTranslations("cast.panel.scene");
  const tScene = useTranslations("cast.scenes");
  const [minutes, setMinutes] = useState(5);
  const headingId = useId();
  const reasonId = useId();

  const scenes = CAST_SCENE_KEYS.filter((scene) => scene !== "draft" || hasDraft);
  const blocks = new Map(scenes.map((scene) => [scene, sceneBlock(obs, scene)]));
  const current = shownScene(obs, state);
  const missing = scenes.filter((scene) => blocks.get(scene) === "missing");
  const block = blocks.get("match") ?? (missing.length > 0 ? "missing" : null);

  const button = (scene: CastSceneKey) => (
    <CastButton
      key={scene}
      workspaceId={state.workspace_id}
      update={scene === "pause" ? { scene, pause_minutes: minutes } : { scene }}
      variant={current === scene ? "accent" : "outline"}
      aria-pressed={current === scene}
      disabled={blocks.get(scene) !== null}
      aria-describedby={blocks.get(scene) === null ? undefined : reasonId}
    >
      {tScene(scene)}
    </CastButton>
  );

  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h2 id={headingId} className="text-caption font-semibold text-[color:var(--aqt-fg-muted)]">
        {t("title")}
      </h2>
      <div className="grid grid-cols-2 gap-2">
        {scenes.filter((scene) => scene !== "pause" || blocks.get(scene) === null).map(button)}
        {/* A caster who switches scenes in OBS by hand still needs the break's clock. */}
        {blocks.get("pause") === null ? null : (
          <CastButton workspaceId={state.workspace_id} update={{ pause_minutes: minutes }}>
            {t("startTimer")}
          </CastButton>
        )}
        <Select value={String(minutes)} onValueChange={(value) => setMinutes(Number(value))}>
          <SelectTrigger
            aria-label={t("minutesLabel")}
            className="h-full min-h-10 pointer-coarse:min-h-11"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAUSE_MINUTES.map((count) => (
              <SelectItem key={count} value={String(count)}>
                {t("minutes", { count })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {pauseUntil === null ? null : <PauseLeft workspaceId={state.workspace_id} until={pauseUntil} />}
      {block === null ? null : (
        <p id={reasonId} className="text-caption text-[color:var(--aqt-fg-muted)]">
          {t(block, { count: missing.length, scenes: missing.map((scene) => tScene(scene)).join(", ") })}
        </p>
      )}
      {state.encounter_id === null ? null : (
        <Moment
          workspaceId={state.workspace_id}
          encounterId={state.encounter_id}
          unsaved={obs !== null && obs.streaming && !obs.replay}
        />
      )}
    </section>
  );
}

/** Remembers this second of the match for the recording. */
function Moment({
  workspaceId,
  encounterId,
  unsaved
}: Readonly<{ workspaceId: number; encounterId: number; /** OBS is on air without its replay buffer. */ unsaved: boolean }>) {
  const t = useTranslations("cast.panel.moment");
  const { mutate, isPending } = useCastUpdate(workspaceId);
  const hintId = useId();
  return (
    <div className="space-y-2 pt-2">
      <Button
        variant="outline"
        loading={isPending}
        aria-describedby={unsaved ? hintId : undefined}
        className={cn(targetClass, "w-full")}
        onClick={() =>
          mutate({ moment: { encounter_id: encounterId } }, { onSuccess: () => notify.success(t("saved")) })
        }
      >
        {t("action")}
      </Button>
      {unsaved ? (
        <p id={hintId} className="text-caption text-[color:var(--aqt-fg-muted)]">
          {t("noReplay")}
        </p>
      ) : null}
    </div>
  );
}

function PauseLeft({ workspaceId, until }: Readonly<{ workspaceId: number; until: number }>) {
  const t = useTranslations("cast.panel.scene");
  const now = useNow({ updateInterval: 1000 });
  const seconds = Math.ceil((until - now.getTime()) / 1000);
  if (seconds <= 0) return null;
  return (
    <div className="flex items-center justify-between gap-3">
      <p role="timer" className="aqt-tnum text-body">
        {t("pauseLeft", { time: clock(seconds) })}
      </p>
      <CastButton workspaceId={workspaceId} update={{ pause_minutes: 0 }}>
        {t("endPause")}
      </CastButton>
    </div>
  );
}
