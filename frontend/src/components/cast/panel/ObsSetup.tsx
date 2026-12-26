"use client";

import { createElement, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, Grip } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { castSetup } from "@/disciplines/registry/cast-setup";
import { workspaceQuery } from "@/hooks/cast/reads";
import { useCastStyle, type CastSceneStyle } from "@/hooks/cast/useCastStyle";
import { useCommunityColor } from "@/hooks/cast/useCommunityColor";
import { castPalette, type CastShades } from "@/lib/cast/palette";
import { buildSceneCollection } from "@/lib/cast/scene-collection";
import {
  CAST_SCENE_KEYS,
  castLivePath,
  castPanelPath,
  castScenePath,
  OBS_SCENE_NAMES,
  OBS_TRANSITION_NAMES
} from "@/lib/cast/scenes";
import { makeStinger, stingerFileName, stingerMoments } from "@/lib/cast/stinger";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { cn } from "@/lib/utils";
import type { CastObs, CastState } from "@/types/cast.types";

import { targetClass } from "./CastButton";
import type { CastCommunity } from "./CastPanel";
import { CopyRow } from "./CopyRow";
import { LayerAddresses } from "./LayerAddresses";
import { SetupStep } from "./SetupStep";
import { ThemeStep } from "./ThemeStep";

const TEXT = "text-body text-[color:var(--aqt-fg-muted)] wrap-anywhere";
const STEPS = "list-decimal space-y-6 pl-5 marker:font-semibold marker:text-[color:var(--aqt-fg-muted)]";

/** How to get the broadcast and this panel into OBS. Rendered after a press, so `window` is there. */
export function ObsSetup({
  community,
  state,
  obs,
  onBack
}: Readonly<{
  community: CastCommunity;
  /** `undefined` until it is read. */
  state: CastState | undefined;
  obs: CastObs | null;
  onBack: () => void;
}>) {
  const t = useTranslations("cast.panel.setup");
  const { data: workspace } = useQuery(workspaceQuery(community.id));
  const { origin } = window.location;
  // The style hook holds the last style for the scenes: a file or an address of that one would be wrong here.
  const styleKey = state && `${state.theme}:${state.style_id}:${state.style_revision}`;

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-heading font-semibold">{t("title")}</h2>
        {/* The button that opened this view is gone: the way back takes the focus over. */}
        <Button autoFocus variant="outline" size="sm" className="pointer-coarse:min-h-11" onClick={onBack}>
          {t("back")}
        </Button>
      </div>
      <ol className={STEPS}>
        <SetupStep title={t("layer.title")} text={t("layer.text")}>
          <LayerLink address={`${origin}${castLivePath(community.id)}`} isOn={obs?.live ?? false} />
        </SetupStep>
        <SetupStep title={t("look.title")} text={t("look.text")}>
          {state ? <ThemeStep community={community} state={state} /> : <Skeleton className="aspect-video w-full" />}
        </SetupStep>
        {workspace?.disciplines_enabled.map((code) => {
          const setup = castSetup(code);
          return setup && createElement(setup, { key: code });
        })}
        <SetupStep title={t("dock.title")} text={t("dock.text")}>
          <CopyRow value={`${origin}${castPanelPath(community.slug)}`} what={t("dock.address")} />
        </SetupStep>
        <SetupStep title={t("own.title")} text={t("own.text")} />
      </ol>
      <Fold title={t("separate.title")}>
        <p className={TEXT}>{t("separate.text")}</p>
        <SeparateScenes key={styleKey} community={community} state={state} />
      </Fold>
      <Fold title={t("single.title")}>
        <p className={TEXT}>{t("single.text")}</p>
        {state ? <LayerAddresses key={styleKey} state={state} /> : <Skeleton className="h-52 w-full" />}
      </Fold>
    </section>
  );
}

/** One layer with every scene in it: dropped on OBS, a link becomes a source as large as its picture. */
function LayerLink({ address, isOn }: Readonly<{ address: string; isOn: boolean }>) {
  const t = useTranslations("cast.panel.setup.layer");
  return (
    <div className="space-y-3">
      <Button asChild className={cn(targetClass, "w-full cursor-grab active:cursor-grabbing")}>
        {/* OBS names the source after the parameter and cuts it off the address. */}
        <a
          href={`${address}?layer-name=Kacheli`}
          draggable
          onClick={(event) => {
            event.preventDefault();
            notify.info(t("dragHint"));
          }}
        >
          <Grip aria-hidden />
          {t("drag")}
        </a>
      </Button>
      <p role="status" className="flex items-start gap-2 text-body wrap-anywhere">
        <StatusDot tone={isOn ? "success" : "neutral"} className="mt-[0.45em] shrink-0" />
        {t(isOn ? "on" : "waiting")}
      </p>
      <Fold title={t("byHand")}>
        <p className={TEXT}>{t("byHandText")}</p>
        <CopyRow value={address} what={t("address")} />
      </Fold>
    </div>
  );
}

/** The way it was done before the layer: a collection of our scenes with a file for the transition between them. */
function SeparateScenes({
  community,
  state
}: Readonly<{ community: CastCommunity; state: CastState | undefined }>) {
  const t = useTranslations("cast.panel.setup");
  const locale = useObsLocale();
  return (
    <ol className={STEPS}>
      <SetupStep title={t("file.title")} text={t("file.text")}>
        {state ? <SceneFiles community={community} state={state} /> : <Skeleton className="h-10 w-full" />}
      </SetupStep>
      <SetupStep title={t("import.title")} text={t("import.text")} />
      <SetupStep title={t("transition.title")} text={t("transition.text")}>
        {state ? <TransitionFields state={state} /> : <Skeleton className="h-24 w-full" />}
      </SetupStep>
      <SetupStep title={t("custom.title")} text={t("custom.text")}>
        <ul className="space-y-3">
          {CAST_SCENE_KEYS.map((scene) => (
            <li key={scene}>
              <CopyRow
                label={OBS_SCENE_NAMES[locale][scene]}
                value={`${window.location.origin}${castScenePath(community.id, scene)}`}
                what={OBS_SCENE_NAMES[locale][scene]}
              />
            </li>
          ))}
        </ul>
      </SetupStep>
    </ol>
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
  const brand = useCommunityColor(community.color, community.iconUrl);
  const transition = useMutation({
    mutationFn: ({ style, shades }: { style: CastSceneStyle; shades: CastShades; fileName: string }) =>
      makeStinger(style, shades, community.iconUrl),
    meta: { suppressErrorToast: true },
    onSuccess: (file, { fileName }) => save(file, fileName),
    onError: () => notify.error(t("transitionFailed"))
  });
  // The colour is a part of both files.
  if (!style || !brand.settled) return <Skeleton className="h-10 w-full" />;

  const shades = castPalette(style.document.colors, { a: null, b: null, event: brand.color }).event;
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

/** What few need, out of the way of those who do not. */
function Fold({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button variant="outline" className={cn(targetClass, "group/trigger w-full justify-between text-left")}>
          {title}
          <ChevronDown aria-hidden className={triggerChevronClass} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 pt-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}
