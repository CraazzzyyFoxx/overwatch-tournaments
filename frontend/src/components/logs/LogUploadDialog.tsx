"use client";

import { useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { FilePlus, FileUp, FolderOpen, RefreshCw, Settings } from "lucide-react";
import { EmptyNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { FileButton } from "@/components/ui/file-button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, DialogTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@craazzzyyfoxx/admin-kit/ui/select";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TONE_TEXT, type Tone } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { useFormatter } from "@/lib/datetime/client";
import {
  directoryErrorCode, listLogFiles, LogDirectoryError,
  type LogDirectoryHandle, type LogFileEntry
} from "@/lib/logs/browser-directory";
import {
  refusedFile, useLogAutoUpload, useLogAutoUploadStore,
  type AutoUploadEntryState, type LiveMatch
} from "@/lib/logs/use-log-auto-upload";
import { useLogDirectory } from "@/lib/logs/use-log-directory";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { cn } from "@/lib/utils";
import adminService from "@/services/admin.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import type { LogUploadScope } from "@/types/admin.types";
import type { Encounter } from "@/types/encounter.types";
import { AutoUploadStatus } from "./AutoUploadStatus";

const LOG_FILE_ACCEPT = ".log,.txt,.csv";

/** Opens the dialog without a trigger, e.g. from a table command. */
export interface LogUploadHandle {
  /** `turnOnAuto`: the folder connected in this dialog is watched from then on, without a trip to the settings. */
  open: (options?: { turnOnAuto?: boolean }) => void;
}

interface LogUploadDialogProps {
  /** Tournament scope may pin one encounter; a mix scope is already fixed, so no encounter is offered. */
  scope: LogUploadScope;
  /** Tournament encounters to pick from; unused for a mix. */
  encounters?: Encounter[];
  /** Omitted when the dialog is opened through `ref` instead. */
  trigger?: ReactNode;
  ref?: Ref<LogUploadHandle>;
  onUploaded?: () => void;
  /** Watch the folder and offer the automatic tab. Only the encounter and lobby rooms opt in. */
  autoUpload?: boolean;
  /** The match of this room while it is on air: its growing log feeds the broadcast. */
  live?: LiveMatch | null;
}

const NO_ENCOUNTER_VALUE = "none";
// A log touched this recently is most likely still being written by the game.
const WRITING_MS = 60_000;

const ENTRY_TONE: Record<AutoUploadEntryState, Tone> = {
  waiting: "neutral",
  uploading: "info",
  uploaded: "success",
  rejected: "warning",
  failed: "danger"
};

export function LogUploadDialog(props: Readonly<LogUploadDialogProps>) {
  const accountId = useAuthProfileStore((state) => state.user?.id);
  // A different account must never inherit an open folder listing or selection.
  return <DirectoryUploadDialog key={accountId ?? "anonymous"} {...props} />;
}

function DirectoryUploadDialog({
  scope, encounters = [], trigger, ref, onUploaded, autoUpload = false, live
}: Readonly<LogUploadDialogProps>) {
  const t = useTranslations("accountSettings.logDirectory");
  const format = useFormatter();
  const describeError = useDescribeError();
  const directory = useLogDirectory();
  // Mounted with the trigger, not the open dialog: watching outlives the modal.
  useLogAutoUpload({ enabled: autoUpload, scope, live, onUploaded });
  const watcher = useLogAutoUploadStore();
  const encounterInputId = useId();
  const scanId = useRef(0);
  const turnOnAuto = useRef(false);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("manual");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listing, setListing] = useState<{ handle: LogDirectoryHandle; files: LogFileEntry[]; at: number } | null>(null);
  // Files chosen one by one from any folder, beside the saved folder's listing.
  const [picked, setPicked] = useState<{ files: File[]; at: number }>({ files: [], at: 0 });
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const initialEncounterId = "tournamentId" in scope ? scope.encounterId ?? null : null;
  const [selectedEncounterId, setSelectedEncounterId] = useState(
    initialEncounterId != null ? initialEncounterId.toString() : NO_ENCOUNTER_VALUE
  );
  const availableFiles = listing?.handle === directory.handle ? listing.files : [];
  const rows = [
    ...picked.files.map((file) => ({ key: `picked:${file.name}`, name: file.name, lastModified: file.lastModified, size: file.size, at: picked.at, read: async () => file, folder: false })),
    ...availableFiles.map((entry) => ({ key: `folder:${entry.name}`, name: entry.name, lastModified: entry.lastModified, size: entry.size, at: listing?.at ?? 0, read: () => entry.handle.getFile(), folder: true }))
  ];
  const selectedRows = rows.filter((row) => selectedKeys.has(row.key));
  // A picked file may share its name with a folder file; one upload cannot carry both.
  const duplicateNames = [...new Set(selectedRows.map((row) => row.name).filter((name, index, names) => names.indexOf(name) !== index))];
  const isMix = "customGameId" in scope;
  // The pregame room passes its own encounter only: nothing to choose.
  const fixedEncounter = initialEncounterId != null && encounters.length === 1 ? encounters[0] : null;
  const watching = watcher.holder != null && watcher.status === "watching";
  const watcherTarget = watcher.target;
  const watcherEncounterId = watcherTarget && "tournamentId" in watcherTarget ? watcherTarget.encounterId ?? null : null;
  const autoTarget = watcherTarget && "customGameId" in watcherTarget
    ? t("auto.targetMix")
    : watcherEncounterId == null
    ? t("auto.targetTournament")
    : t("auto.targetEncounter", {
      encounter: encounters.find((encounter) => encounter.id === watcherEncounterId)?.name ?? `#${watcherEncounterId}`
    });

  const uploadMutation = useMutation({
    mutationFn: async () => {
      const accountId = directory.accountId;
      if (accountId == null || useAuthProfileStore.getState().user?.id !== accountId) {
        throw new LogDirectoryError("account");
      }
      const files = await Promise.all(selectedRows.map((row) => row.read()));
      if (useAuthProfileStore.getState().user?.id !== accountId) throw new LogDirectoryError("account");
      return adminService.uploadMatchLogs({
        ...("tournamentId" in scope
          ? { tournamentId: scope.tournamentId, encounterId: selectedEncounterId === NO_ENCOUNTER_VALUE ? null : Number(selectedEncounterId) }
          : scope),
        files
      });
    },
    onSuccess: (result) => {
      const uploadedCount = result.uploaded.length;
      const uploadedNames = new Set(result.uploaded.map((item) => item.filename.split(/[\\/]/).at(-1) ?? item.filename));
      setSelectedKeys((keys) => new Set(Array.from(keys).filter((key) => !uploadedNames.has(key.slice(key.indexOf(":") + 1)))));
      setListing((current) => current ? { ...current, files: current.files.filter((file) => !uploadedNames.has(file.name)) } : null);
      setPicked((current) => ({ ...current, files: current.files.filter((file) => !uploadedNames.has(file.name)) }));
      if (uploadedCount) onUploaded?.();
      // Refused files keep the dialog open, listed and still selected: a retry must not resend successes.
      if (result.errors.length === 0) setOpen(false);
      const incomplete = result.uploaded.filter((item) => item.missing_events?.length);
      if (incomplete.length) {
        notify.warning(t("queued"), {
          description: (
            <ul className="space-y-1">
              {incomplete.map((item) => (
                <li key={item.record_id} className="wrap-anywhere">
                  {`${item.filename}: ${t("missingEvents", { missing: item.missing_events!.join("_") })}`}
                </li>
              ))}
            </ul>
          )
        });
      } else if (result.errors.length === 0) {
        notify.success(t("queued"), { description: t("queuedDescription", { count: uploadedCount }) });
      }
    },
    // Said in the dialog.
    meta: { suppressErrorToast: true },
    onError: (cause) => {
      setError(cause instanceof LogDirectoryError || (cause instanceof Error && ["NotFoundError", "NotAllowedError", "SecurityError"].includes(cause.name))
        ? t(`errors.${directoryErrorCode(cause)}`)
        : `${t("errors.upload")} ${describeError(cause).message}`);
    }
  });

  async function loadFiles(replace = false) {
    const currentScanId = ++scanId.current;
    setBusy(true);
    setError(null);
    try {
      const handle = await (replace ? directory.select() : directory.access());
      if (currentScanId !== scanId.current || !handle) return;
      if (turnOnAuto.current) directory.setAutoUpload(true);
      const files = await listLogFiles(handle);
      if (currentScanId !== scanId.current) return;
      const at = Date.now();
      setListing({ handle, files, at });
      // The match just played: the newest log the game has stopped writing.
      const newestFinished = files.find((file) => at - file.lastModified >= WRITING_MS);
      // Hand-picked files stay the selection across a refresh; only without them
      // does the folder's newest log get preselected.
      setSelectedKeys((keys) => {
        const picks = Array.from(keys).filter((key) => key.startsWith("picked:"));
        return new Set(picks.length || !newestFinished ? picks : [`folder:${newestFinished.name}`]);
      });
      uploadMutation.reset();
    } catch (cause) {
      if (currentScanId === scanId.current) setError(t(`errors.${directoryErrorCode(cause)}`));
    } finally {
      if (currentScanId === scanId.current) setBusy(false);
    }
  }

  function addPickedFiles(added: File[]) {
    const addedNames = new Set(added.map((file) => file.name));
    // Picking the same name again replaces the earlier pick.
    setPicked((current) => ({ files: [...added, ...current.files.filter((file) => !addedNames.has(file.name))], at: Date.now() }));
    // Picking files by hand means "these ones": drop the folder's preselected newest log.
    setSelectedKeys((keys) => new Set([
      ...Array.from(keys).filter((key) => key.startsWith("picked:")),
      ...added.map((file) => `picked:${file.name}`)
    ]));
    uploadMutation.reset();
  }

  const locked = busy || uploadMutation.isPending;
  const canSubmit = selectedRows.length > 0 && duplicateNames.length === 0 && !locked;
  const visibleError = error ?? (directory.error ? t(`errors.${directoryErrorCode(directory.error)}`) : null);

  function handleOpenChange(nextOpen: boolean, options: { turnOnAuto?: boolean } = {}) {
    if (locked) return;
    if (nextOpen) {
      turnOnAuto.current = options.turnOnAuto ?? false;
      setTab("manual");
      setError(null);
      setSelectedEncounterId(initialEncounterId != null ? initialEncounterId.toString() : NO_ENCOUNTER_VALUE);
      uploadMutation.reset();
      // A saved folder is read at once (any permission prompt keeps this click);
      // without one, the empty state asks first instead of springing the picker.
      if (directory.handle) void loadFiles();
      else setListing(null);
      setPicked({ files: [], at: 0 });
      setSelectedKeys(new Set());
    }
    setOpen(nextOpen);
  }

  // Same path as the trigger, so the saved folder is still read inside the
  // click that grants any permission prompt.
  useImperativeHandle(ref, () => ({
    open: (options) => {
      if (!directory.isLoading) handleOpenChange(true, options);
    }
  }));

  function openSettings() {
    setOpen(false);
    useAccountSettingsModalStore.getState().open("logs");
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => handleOpenChange(nextOpen)}>
      {trigger ? <DialogTrigger asChild disabled={directory.isLoading}>{trigger}</DialogTrigger> : null}
      <DialogContent className="max-w-xl gap-5">
        <DialogHeader>
          <DialogTitle>{t("uploadTitle")}</DialogTitle>
          <DialogDescription>
            {isMix
              ? t("encounterId" in scope ? "uploadHintMixMatch" : "uploadHintMix")
              : fixedEncounter
              ? t("uploadHintEncounter", { encounter: fixedEncounter.name })
              : t("uploadHintTournament")}
          </DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={setTab} className="min-w-0 space-y-4">
          {autoUpload ? (
            <TabsList variant="pill" aria-label={t("tabs.label")}>
              <TabsTrigger value="manual">{t("tabs.manual")}</TabsTrigger>
              <TabsTrigger value="auto" disabled={uploadMutation.isPending} dot={watching ? { tone: "accent", label: t("tabs.autoOn") } : undefined}>
                {t("tabs.auto")}
              </TabsTrigger>
            </TabsList>
          ) : null}

          <TabsContent value="manual" className="mt-0 space-y-4">
            {directory.handle ? (
              <div className="flex items-center gap-1 rounded-lg border border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-1)] py-1 pl-3 pr-1">
                <FolderOpen className="size-4 shrink-0 text-[color:var(--aqt-fg-muted)]" aria-hidden />
                <span className="ml-1.5 min-w-0 flex-1 truncate text-sm font-medium text-[color:var(--aqt-fg)]" title={directory.handle.name}>
                  {directory.handle.name}
                </span>
                <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={() => void loadFiles()}>
                  {busy ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden />}
                  {t("refresh")}
                </Button>
                <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={() => void loadFiles(true)}>
                  {t("replace")}
                </Button>
              </div>
            ) : (
              <EmptyNote
                title={t("emptyTitle")}
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button type="button" variant="outline" disabled={locked || directory.isLoading} onClick={() => void loadFiles(true)}>
                      <FolderOpen className="size-4" aria-hidden />
                      {t("select")}
                    </Button>
                    <FileButton accept={LOG_FILE_ACCEPT} multiple variant="ghost" disabled={locked} onFiles={addPickedFiles}>
                      <FilePlus className="size-4" aria-hidden />
                      {t("pickFiles")}
                    </FileButton>
                  </div>
                }
              >
                <p className="text-pretty">{t("hint")}</p>
              </EmptyNote>
            )}
            <p className="sr-only" role="status">{busy ? t("scanning") : ""}</p>
            {visibleError ? <p className="text-sm text-destructive" role="alert">{visibleError}</p> : null}
            {rows.length ? (
              <fieldset disabled={locked} className="min-w-0">
                <legend className="sr-only">{t("files")}</legend>
                <ul className="max-h-72 divide-y divide-[color:var(--aqt-border)] overflow-y-auto rounded-lg border border-[color:var(--aqt-border)]">
                  {rows.map((row) => (
                    <li key={row.key}>
                      <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-[color:var(--aqt-overlay-2)] has-[[data-state=checked]]:bg-[color:color-mix(in_srgb,var(--aqt-teal)_8%,transparent)]">
                        <Checkbox
                          checked={selectedKeys.has(row.key)}
                          disabled={locked}
                          onCheckedChange={(checked) => {
                            setSelectedKeys((current) => {
                              const next = new Set(current);
                              if (checked === true) next.add(row.key); else next.delete(row.key);
                              return next;
                            });
                          }}
                        />
                        <span className="min-w-0 flex-1 truncate text-[color:var(--aqt-fg)]" title={row.name}>{row.name}</span>
                        {row.folder && row.at - row.lastModified < WRITING_MS ? (
                          <span className="shrink-0 text-caption text-warning">{t("writing")}</span>
                        ) : (
                          <span className="shrink-0 text-caption tabular-nums text-[color:var(--aqt-fg-muted)]">
                            {format.relativeTime(new Date(row.lastModified), { now: row.at, style: "short" })}
                          </span>
                        )}
                        <span className="w-16 shrink-0 text-right text-caption tabular-nums text-[color:var(--aqt-fg-dim)]">
                          {format.number(Math.max(1, row.size / 1024), { style: "unit", unit: "kilobyte", maximumFractionDigits: 0 })}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            ) : listing && listing.handle === directory.handle ? (
              <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("empty")}</p>
            ) : null}
            {directory.handle ? (
              <FileButton
                accept={LOG_FILE_ACCEPT}
                multiple
                variant="ghost"
                size="sm"
                className="-ml-2"
                disabled={locked}
                onFiles={addPickedFiles}
              >
                <FilePlus className="size-4" aria-hidden />
                {t("pickFilesElsewhere")}
              </FileButton>
            ) : null}
            {duplicateNames.length ? (
              <p className="text-sm text-destructive" role="alert">{t("duplicate", { names: duplicateNames.join(", ") })}</p>
            ) : null}
            {uploadMutation.data?.errors.length ? (
              <div className="space-y-1 text-sm text-destructive" role="alert">
                <p className="font-medium">{t("partial")}</p>
                <p>{t("partialDescription", { uploaded: uploadMutation.data.uploaded.length, failed: uploadMutation.data.errors.length })}</p>
                <ul className="space-y-1">
                  {uploadMutation.data.errors.map((failure, index) => <li key={index} className="break-all">{failure.filename ? `${failure.filename}: ` : ""}{describeError(refusedFile(failure)).message}</li>)}
                </ul>
              </div>
            ) : null}
            {fixedEncounter || isMix ? null : (
              <div className="space-y-2">
                <Label htmlFor={encounterInputId}>{t("encounter")}</Label>
                <Select value={selectedEncounterId} onValueChange={setSelectedEncounterId} disabled={locked}>
                  <SelectTrigger id={encounterInputId}><SelectValue placeholder={t("autoEncounter")} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_ENCOUNTER_VALUE}>{t("autoEncounter")}</SelectItem>
                    {encounters.map((encounter) => <SelectItem key={encounter.id} value={encounter.id.toString()}>{encounter.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </TabsContent>

          <TabsContent value="auto" className="mt-0 space-y-4">
            {directory.autoUpload ? (
              <>
                <AutoUploadStatus folder={directory.handle?.name ?? ""} idle={t("auto.otherTab")} target={autoTarget} />
                <AutoUploadFeed />
                <p className="text-caption text-pretty text-[color:var(--aqt-fg-dim)]">
                  {t("auto.tabNote")}{" "}
                  <Button
                    type="button"
                    variant="link"
                    size="inline"
                    className="text-[color:inherit] underline underline-offset-2 hover:text-[color:var(--aqt-fg)]"
                    onClick={openSettings}
                  >
                    {t("auto.manage")}
                  </Button>
                </p>
              </>
            ) : (
              <EmptyNote
                title={t("auto.offTitle")}
                action={
                  <Button type="button" variant="outline" onClick={openSettings}>
                    <Settings className="size-4" aria-hidden />
                    {t("auto.openSettings")}
                  </Button>
                }
              >
                <p className="text-pretty">{t("auto.offHint")}</p>
              </EmptyNote>
            )}
          </TabsContent>
        </Tabs>
        <DialogFooter>
          {tab === "manual" ? (
            <>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={locked}>{t("cancel")}</Button>
              <Button type="button" onClick={() => { setError(null); uploadMutation.mutate(); }} disabled={!canSubmit}>
                {uploadMutation.isPending ? <Spinner className="mr-2" /> : <FileUp className="mr-2 size-4" aria-hidden />}
                {t("upload", { count: selectedRows.length })}
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("close")}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AutoUploadFeed() {
  const t = useTranslations("accountSettings.logDirectory");
  const format = useFormatter();
  const describeError = useDescribeError();
  const entries = useLogAutoUploadStore((state) => state.entries);

  if (!entries.length) return <p className="text-caption text-pretty text-[color:var(--aqt-fg-muted)]">{t("auto.feedEmpty")}</p>;
  return (
    <ul aria-label={t("auto.feed")} className="divide-y divide-[color:var(--aqt-border)] rounded-lg border border-[color:var(--aqt-border)]">
      {entries.map((entry) => (
        <li key={entry.name} className="space-y-0.5 px-3 py-2">
          <div className="flex items-center gap-3 text-sm">
            <span className="min-w-0 flex-1 truncate text-[color:var(--aqt-fg)]" title={entry.name}>{entry.name}</span>
            <span className={cn("shrink-0 text-caption", TONE_TEXT[ENTRY_TONE[entry.state]])}>
              {t(`auto.state.${entry.state}`, { time: format.dateTime(new Date(entry.at), { timeStyle: "short" }) })}
            </span>
          </div>
          {entry.failure ? <p className="text-caption text-pretty text-[color:var(--aqt-fg-dim)]">{describeError(entry.failure).message}</p> : null}
          {entry.missing?.length ? (
            <p className="text-caption text-pretty text-warning">{t("missingEvents", { missing: entry.missing.join("_") })}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
