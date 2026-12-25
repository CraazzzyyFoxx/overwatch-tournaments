"use client";

import type { ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { useCastStyle, type CastSceneStyle } from "@/hooks/cast/useCastStyle";
import { castPalette, type CastShades } from "@/lib/cast/palette";
import { buildSceneCollection } from "@/lib/cast/scene-collection";
import {
  CAST_SCENE_KEYS,
  castPanelPath,
  castScenePath,
  OBS_SCENE_NAMES,
  OBS_TRANSITION_NAMES
} from "@/lib/cast/scenes";
import { makeStinger, stingerFileName, stingerMoments } from "@/lib/cast/stinger";
import { notify } from "@/lib/notify";
import type { CastState } from "@/types/cast.types";

import { targetClass } from "./CastButton";
import type { CastCommunity } from "./CastPanel";
import { CopyRow } from "./CopyRow";
import { LayerAddresses } from "./LayerAddresses";

/** The game keeps this setting only in its file; it moves the spectator bar out from under our graphics. */
const OVERWATCH_SECTION = "[Render.13]";
const OVERWATCH_LINE = 'BroadcastMarginTop = "0.500000"';

/** How to get the scenes and this panel into OBS. Rendered after a press, so `window` is there. */
export function ObsSetup({
  community,
  state,
  onBack
}: Readonly<{
  community: CastCommunity;
  /** `undefined` until it is read. */
  state: CastState | undefined;
  onBack: () => void;
}>) {
  const t = useTranslations("cast.panel.setup");
  const locale = useObsLocale();
  const { origin } = window.location;
  // The style hook holds the last style for the scenes: a file or an address of that one would be wrong here.
  const styleKey = state && `${state.style_id}:${state.style_revision}`;

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-heading font-semibold">{t("title")}</h2>
        {/* The button that opened this view is gone: the way back takes the focus over. */}
        <Button autoFocus variant="outline" size="sm" className="pointer-coarse:min-h-11" onClick={onBack}>
          {t("back")}
        </Button>
      </div>
      <ol className="list-decimal space-y-6 pl-5 marker:font-semibold marker:text-[color:var(--aqt-fg-muted)]">
        <Step title={t("file.title")} text={t("file.text")}>
          {state ? (
            <SceneFiles key={styleKey} community={community} state={state} />
          ) : (
            <Skeleton className="h-10 w-full" />
          )}
        </Step>
        <Step title={t("import.title")} text={t("import.text")} />
        <Step title={t("transition.title")} text={t("transition.text")}>
          {state ? <TransitionFields key={styleKey} state={state} /> : <Skeleton className="h-24 w-full" />}
        </Step>
        <Step
          title={t("game.title")}
          text={t("game.text", { file: t("game.path"), section: OVERWATCH_SECTION })}
        >
          <CopyRow value={OVERWATCH_LINE} what={t("game.line")} />
        </Step>
        <Step title={t("dock.title")} text={t("dock.text")}>
          <CopyRow value={`${origin}${castPanelPath(community.slug)}`} what={t("dock.address")} />
        </Step>
        <Step title={t("own.title")} text={t("own.text")} />
        <Step title={t("custom.title")} text={t("custom.text")}>
          <ul className="space-y-3">
            {CAST_SCENE_KEYS.map((scene) => (
              <li key={scene}>
                <CopyRow
                  label={OBS_SCENE_NAMES[locale][scene]}
                  value={`${origin}${castScenePath(community.id, scene)}`}
                  what={OBS_SCENE_NAMES[locale][scene]}
                />
              </li>
            ))}
          </ul>
        </Step>
        <Step title={t("single.title")} text={t("single.text")}>
          {state ? <LayerAddresses key={styleKey} state={state} /> : <Skeleton className="h-52 w-full" />}
        </Step>
      </ol>
    </section>
  );
}

/** The language the names in OBS are in. */
const useObsLocale = () => (useLocale() === "en" ? "en" : "ru");

function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The scenes, and the video of the transition between them: OBS looks for the second file beside the first. */
function SceneFiles({ community, state }: Readonly<{ community: CastCommunity; state: CastState }>) {
  const t = useTranslations("cast.panel.setup.file");
  const locale = useObsLocale();
  const style = useCastStyle(state);
  const transition = useMutation({
    mutationFn: ({ style, shades }: { style: CastSceneStyle; shades: CastShades; fileName: string }) =>
      makeStinger(style, shades, community.iconUrl),
    meta: { suppressErrorToast: true },
    onSuccess: (file, { fileName }) => save(file, fileName),
    onError: () => notify.error(t("transitionFailed"))
  });
  if (!style) return <Skeleton className="h-10 w-full" />;

  const shades = castPalette(style.document.colors, { a: null, b: null, event: community.color }).event;
  const fileName = stingerFileName(community.slug, style, shades, community.iconUrl);
  const downloadScenes = () => {
    const collection = buildSceneCollection({
      origin: window.location.origin,
      workspaceId: community.id,
      communityName: community.name,
      locale,
      transition: { fileName, changeMs: stingerMoments(style).change }
    });
    save(
      new Blob([JSON.stringify(collection, null, 2)], { type: "application/json" }),
      `owt-${community.slug}-obs.json`
    );
  };

  return (
    <div className="flex flex-wrap gap-2">
      <Button className={targetClass} onClick={downloadScenes}>
        {t("scenes")}
      </Button>
      <Button
        className={targetClass}
        loading={transition.isPending}
        onClick={() => transition.mutate({ style, shades, fileName })}
      >
        {t("transition")}
      </Button>
    </div>
  );
}

/** What to type into OBS by hand, for whoever already has our scenes there. */
function TransitionFields({ state }: Readonly<{ state: CastState }>) {
  const t = useTranslations("cast.panel.setup.transition");
  const locale = useObsLocale();
  const style = useCastStyle(state);
  if (!style) return <Skeleton className="h-24 w-full" />;
  return (
    <div className="space-y-3">
      <CopyRow label={t("name")} value={OBS_TRANSITION_NAMES[locale]} what={t("name")} />
      <CopyRow label={t("point")} value={String(stingerMoments(style).change)} what={t("point")} />
    </div>
  );
}

function Step({ title, text, children }: Readonly<{ title: string; text: string; children?: ReactNode }>) {
  return (
    <li className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-ui font-semibold">{title}</h3>
        <p className="text-body text-[color:var(--aqt-fg-muted)] wrap-anywhere">{text}</p>
      </div>
      {children}
    </li>
  );
}
