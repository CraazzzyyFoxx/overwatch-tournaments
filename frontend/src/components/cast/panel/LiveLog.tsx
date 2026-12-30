"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { canPickLogDirectory, directoryErrorCode } from "@/lib/logs/browser-directory";
import { useLogAutoUpload, useLogAutoUploadStore } from "@/lib/logs/use-log-auto-upload";
import { useLogDirectory } from "@/lib/logs/use-log-directory";

import { targetClass } from "./CastButton";

const HINT = "text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere";

/** Follows the log of the map in play when this computer has made the game lobby: the score and the kill streaks come by themselves. */
export function LiveLog({
  state,
  encounterId,
  discipline
}: Readonly<{ state: ReceivedCastState; encounterId: number; discipline: string | undefined }>) {
  const t = useTranslations("cast.panel.live");
  if (!state.caster_hosts || state.tournament_id === null) return null;
  return (
    <section aria-label={t("title")} className="space-y-3">
      <h2 className={HINT}>{t("title")}</h2>
      {canPickLogDirectory() ? (
        <FolderLog
          workspaceId={state.workspace_id}
          tournamentId={state.tournament_id}
          encounterId={encounterId}
          discipline={discipline}
          onAir={state.encounter_id === encounterId}
        />
      ) : (
        <p className="text-body">{t("unsupported")}</p>
      )}
    </section>
  );
}

function FolderLog({
  workspaceId,
  tournamentId,
  encounterId,
  discipline,
  onAir
}: Readonly<{
  workspaceId: number;
  tournamentId: number;
  encounterId: number;
  discipline: string | undefined;
  onAir: boolean;
}>) {
  const t = useTranslations("cast.panel.live");
  const logT = useTranslations("accountSettings.logDirectory");
  const directory = useLogDirectory();
  const [failure, setFailure] = useState<unknown>(null);
  useLogAutoUpload({
    enabled: directory.autoUpload,
    scope: { tournamentId, encounterId },
    live: discipline ? { workspaceId, encounterId, discipline, onAir } : null
  });

  if (directory.isLoading) return null;
  if (directory.autoUpload) return <Following />;

  const connect = async () => {
    setFailure(null);
    try {
      if (await directory.access()) directory.setAutoUpload(true);
    } catch (cause) {
      setFailure(cause);
    }
  };
  const error = failure ?? directory.error;
  return (
    <>
      <p className="text-body">{t("connect")}</p>
      <p className={HINT}>{logT("hint")}</p>
      <Button variant="outline" className={targetClass} onClick={() => void connect()}>
        {directory.handle ? t("turnOn", { folder: directory.handle.name }) : logT("select")}
      </Button>
      {error ? (
        <p role="alert" className="text-caption text-danger wrap-anywhere">
          {logT(`errors.${directoryErrorCode(error)}`)}
        </p>
      ) : null}
    </>
  );
}

/** One line: what the watcher is doing, or what is wrong and what to do about it. */
function Following() {
  const t = useTranslations("cast.panel.live");
  const logT = useTranslations("accountSettings.logDirectory");
  const { holder, status, error, grant, entries } = useLogAutoUploadStore();
  const log = entries.at(0);

  let line: string;
  if (holder === null) line = t("otherTab");
  else if (status === "permission") line = logT("auto.permission");
  else if (status === "error") line = logT(`errors.${directoryErrorCode(error)}`);
  else if (!log) line = t("noLog");
  else line = log.map ? t(`map.${log.state}`, { map: log.map }) : t(`log.${log.state}`);

  return (
    <div className="flex items-center justify-between gap-3">
      <p role="status" className="min-w-0 text-body wrap-anywhere">
        {line}
      </p>
      {grant ? (
        <Button variant="outline" className={targetClass} onClick={grant}>
          {logT("auto.grant")}
        </Button>
      ) : null}
    </div>
  );
}
