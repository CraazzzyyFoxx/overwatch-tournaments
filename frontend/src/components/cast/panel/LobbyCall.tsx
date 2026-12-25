"use client";

import { useId, useState } from "react";
import { useNow, useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";

import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { casterCall } from "@/lib/cast/lobby";
import { clock } from "@/lib/format";
import { cn } from "@/lib/utils";

import { CastButton, targetClass } from "./CastButton";
import { useCastUpdate, useInviteTag } from "./hooks";

const HINT = "text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere";
/** The server's own limit. */
const TAG_LENGTH = 64;

interface LobbyCallProps {
  state: ReceivedCastState;
  encounterId: number;
  /** A map of the match is over: whether the caster came is old news, unless its teams still wait for him. */
  started?: boolean;
  className?: string;
}

/** The teams of a picked match do not start until the caster answers them: he is in their lobby, or they go without him. */
export function LobbyCall({ state, encounterId, started = false, className }: Readonly<LobbyCallProps>) {
  const t = useTranslations("cast.panel.lobby");
  const now = useNow({ updateInterval: 1000 }).getTime();
  const call = casterCall(state, encounterId, now);
  if (call === null || (started && call.told !== "waiting")) return null;

  const answer = (told: "joined" | "released" | null) => ({ lobby: { encounter_id: encounterId, state: told } });

  if (call.told !== "waiting") {
    // The time ran out and nobody pressed anything: there is no answer to take back, but he may still come.
    return (
      <div className={cn("flex items-center justify-between gap-3", className)}>
        <p role="status" className={HINT}>
          {t(call.told)}
        </p>
        <CastButton workspaceId={state.workspace_id} update={answer(call.answered ? null : "joined")}>
          {t(call.answered ? "undo" : "join")}
        </CastButton>
      </div>
    );
  }
  return (
    <section
      aria-label={t("title")}
      className={cn(
        "space-y-3 rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] p-3",
        className
      )}
    >
      <div>
        <p className="text-ui font-semibold">{t("title")}</p>
        {call.left === null ? null : <p className={HINT}>{t("left", { time: clock(call.left / 1000) })}</p>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <CastButton workspaceId={state.workspace_id} update={answer("joined")} variant="default">
          {t("join")}
        </CastButton>
        <CastButton workspaceId={state.workspace_id} update={answer("released")}>
          {t("release")}
        </CastButton>
      </div>
      <InviteTag workspaceId={state.workspace_id} />
    </section>
  );
}

/** Whom the teams invite. The server fills in the caster's own BattleTag; an observer's may be typed instead. */
function InviteTag({ workspaceId }: Readonly<{ workspaceId: number }>) {
  const t = useTranslations("cast.panel.lobby");
  const tag = useInviteTag(workspaceId);
  const { mutate, isPending } = useCastUpdate(workspaceId);
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const [edited, setEdited] = useState(false);
  const close = () => {
    setEdited(true);
    setDraft(null);
  };

  if (draft === null) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className={HINT}>{tag ? t("invited", { tag }) : t("noTag")}</p>
        <Button
          // The field it replaces had the focus.
          autoFocus={edited}
          variant="outline"
          size="sm"
          className="pointer-coarse:min-h-11"
          aria-label={t(tag ? "changeTag" : "addTag")}
          onClick={() => setDraft(tag ?? "")}
        >
          {t(tag ? "change" : "add")}
        </Button>
      </div>
    );
  }
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        mutate({ invite_tag: draft.trim() || null }, { onSuccess: close });
      }}
    >
      <label htmlFor={id} className="text-caption font-medium">
        {t("tagLabel")}
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          autoFocus
          value={draft}
          maxLength={TAG_LENGTH}
          placeholder="Name#1234"
          autoComplete="off"
          spellCheck={false}
          className="min-h-10 min-w-0 flex-1 pointer-coarse:min-h-11"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        />
        <Button type="submit" className={targetClass} loading={isPending}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}
