"use client";

import { useEffect, useId, useRef } from "react";
import { useTranslations } from "next-intl";
import { create } from "zustand";
import { liveLogReader } from "@/disciplines/registry/live-log";
import type { LiveLogEvent, LiveLogReader } from "@/disciplines/types";
import { ApiError, storedRefusal } from "@/lib/api/error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { backgroundInterval } from "@/lib/realtime/background-interval";
import adminService from "@/services/admin.service";
import castMatchService from "@/services/cast-match.service";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import type { LogUploadError, LogUploadScope } from "@/types/admin.types";
import type { CastLiveReport } from "@/types/cast.types";
import { directoryErrorCode, listLogFiles, type LogDirectoryHandle, type LogFileEntry } from "./browser-directory";
import { useLogDirectory } from "./use-log-directory";

export type AutoUploadEntryState = "waiting" | "uploading" | "uploaded" | "rejected" | "failed";

interface AutoUploadEntry {
  name: string;
  state: AutoUploadEntryState;
  at: number;
  /** The map as the game names it; known only in the room of its match. */
  map: string | null;
  /** Why it was `rejected`. */
  failure?: ApiError;
  /** What the `uploaded` log lacks: `kills`, `ultimates`. */
  missing?: string[];
}

interface AutoUploadState {
  /** Instance currently holding the cross-tab lock in this document; `null` = none here. */
  holder: string | null;
  status: "watching" | "permission" | "error";
  error: unknown;
  target: LogUploadScope | null;
  entries: AutoUploadEntry[];
  /** Set while waiting for folder access; call from a click so the browser may prompt. */
  grant: (() => void) | null;
}

export const useLogAutoUploadStore = create<AutoUploadState>(() => ({
  holder: null,
  status: "watching",
  error: null,
  target: null,
  entries: [],
  grant: null
}));

/** The match whose growing log this browser reads, when its computer has made the game lobby. */
export interface LiveMatch {
  workspaceId: number;
  encounterId: number;
  /** The game that writes the log. */
  discipline: string;
  /** The broadcast shows it: kill streaks and wins are told too, and the account need not upload by itself. */
  onAir: boolean;
}

/** A file that appeared or changed after watching began. */
interface TrackedLog {
  stamp: string;
  /** Its size when the watcher first saw it. */
  firstSize: number;
  since: number;
  tried: boolean;
  live: LiveReading | null;
}

interface LiveReading {
  match: LiveMatch;
  reader: LiveLogReader;
  decoder: TextDecoder;
  offset: number;
  /** Finished when the watcher first saw it: news to nobody. */
  old: boolean;
  /** The state told last: when, how much of the file it was read from, and whether it was the end. */
  told: { at: number; offset: number; finished: boolean };
  /** How much of the file there was when its end was last looked for. */
  settled: number;
}

const LOCK_NAME = "aqt-log-auto-upload";
const TICK_MS = 1_000;
const POLL_TICKS = 5;
// shortcut: every poll asks each file of the folder for its size; follow the growing one alone if that gets slow.
const LIVE_POLL_TICKS = 2;
/** How often the match page learns where the map stands. */
const STATE_MS = 5_000;
// The game goes on writing for up to 17 s after its match_end, with silent gaps: a log sent sooner is cut, and the whole
// one becomes a second upload.
// shortcut: where the log is not read as it grows, this also stands in for "the match ended"; the server's
// match_end check is the real gate. A long in-match pause costs one rejected
// upload, and the next write to the file re-arms it.
const QUIET_MS = 20_000;
/** In match time: what a page opened in the middle of a map finds further back is no news. The server ignores a repeat for 10 s. */
const LIVE_NEWS_S = 8;
const LIVE_ATTEMPTS = 3;
const UPLOAD_MS = 60_000;
const FEED_SIZE = 8;
/** The server's `max_match_log_bytes`: it takes no larger log. */
const MAX_LOG_BYTES = 25 * 1024 * 1024;

const stampOf = (file: LogFileEntry) => `${file.lastModified}:${file.size}`;

/** Why the server did not take one file of an upload. */
export const refusedFile = ({ error, status, fields }: LogUploadError) =>
  storedRefusal({ detail: error, fields }, status);

/** Resolves on the next tick, or at once when aborted. The worker keeps the pace while the tab is hidden behind the game. */
function startClock(signal: AbortSignal): () => Promise<void> {
  let wake = () => {};
  const stop = backgroundInterval(TICK_MS, () => wake());
  signal.addEventListener("abort", () => {
    stop();
    wake();
  }, { once: true });
  return () => new Promise((resolve) => {
    if (signal.aborted) resolve();
    else wake = resolve;
  });
}

function record(name: string, state: AutoUploadEntryState, map: string | null, detail: Pick<AutoUploadEntry, "failure" | "missing"> = {}) {
  useLogAutoUploadStore.setState(({ entries }) => ({
    entries: [{ name, state, at: Date.now(), map, ...detail }, ...entries.filter((entry) => entry.name !== name)].slice(0, FEED_SIZE)
  }));
}

/** Waits until read access is granted, here or by any other prompt; `false` when aborted first. */
async function ensurePermission(handle: LogDirectoryHandle, tick: () => Promise<void>, signal: AbortSignal): Promise<boolean> {
  const store = useLogAutoUploadStore;
  while (await handle.queryPermission({ mode: "read" }) !== "granted") {
    if (!store.getState().grant) {
      store.setState({
        status: "permission",
        grant: () => void handle.requestPermission({ mode: "read" }).catch(() => undefined)
      });
    }
    await tick();
    if (signal.aborted) return false;
  }
  if (store.getState().grant) store.setState({ grant: null });
  return true;
}

/**
 * Watches the saved log folder while an encounter or lobby room is open and uploads each
 * log that appears or changes after watching began, once it has been quiet.
 * Files already in the folder are never sent. One watcher per browser: the Web
 * Lock makes other tabs wait their turn. `enabled` is the page's opt-in; the
 * account setting alone does not start it.
 *
 * In the room of a match (`live`) the growing log is read as it is written, and
 * the server is told where the map stands: the match page shows it later. While
 * the match is on air a connected folder is enough for that, and the broadcast
 * hears of streaks and wins. Uploading stays the account's own choice.
 */
export function useLogAutoUpload({
  enabled,
  scope,
  live = null,
  onUploaded
}: Readonly<{ enabled: boolean; scope: LogUploadScope; live?: LiveMatch | null; onUploaded?: () => void }>) {
  const t = useTranslations("accountSettings.logDirectory");
  const directory = useLogDirectory();
  const instance = useId();
  const uploads = directory.autoUpload;
  const handle = enabled && (uploads || live?.onAir) ? directory.handle : null;
  const accountId = directory.accountId;
  // Callers build `scope` inline: the effect restarts on its value, not its identity.
  const scopeKey = JSON.stringify(scope);
  // The rest is read as it is at each tick: going on air must not make the watcher forget what it saw.
  const latest = useRef({ t, onUploaded, scope, live, uploads });
  useEffect(() => {
    latest.current = { t, onUploaded, scope, live, uploads };
  });

  useEffect(() => {
    if (!handle || accountId == null || !("locks" in navigator)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const store = useLogAutoUploadStore;
    // Its own: a log may still be on its way when the page has gone on to another match.
    const { scope: target } = latest.current;

    async function upload(file: File) {
      if (useAuthProfileStore.getState().user?.id !== accountId) throw new Error("account changed");
      // The watcher keeps the lock of every tab meanwhile.
      return adminService.uploadMatchLogs({ ...target, files: [file] }, AbortSignal.timeout(UPLOAD_MS));
    }

    async function watch(folder: LogDirectoryHandle) {
      if (signal.aborted) return;
      const tick = startClock(signal);
      const baseline = new Map<string, LogFileEntry>();
      const tracked = new Map<string, TrackedLog>();
      /** The server said that another match is on air. */
      let refused = false;
      /** When the newest log a state was told of was written: an older one, seen to end only now, is a map ago. */
      let newestTold = 0;

      async function tell(match: LiveMatch, report: CastLiveReport) {
        // A state is soon followed by a fresher one, unless the map is over.
        const attempts = report.state?.finished === false ? 1 : LIVE_ATTEMPTS;
        for (let attempt = 1; (report.state || !refused) && !signal.aborted; attempt += 1) {
          try {
            return await castMatchService.reportLive(match.workspaceId, match.encounterId, report);
          } catch (cause) {
            if (cause instanceof ApiError && cause.status < 500) {
              if (cause.status === 409) refused = true;
              return;
            }
            if (attempt === attempts) return;
            await tick();
          }
        }
      }

      /** What the game has written since the last look; `quiet` when it has stopped. */
      async function read(log: TrackedLog, entry: LogFileEntry, match: LiveMatch, quiet: boolean): Promise<LiveLogEvent[]> {
        // Shorter than what was seen of it: another file under the same name.
        if (entry.size < (log.live?.offset ?? log.firstSize)) {
          log.live = null;
          log.firstSize = entry.size;
        }
        if (entry.size > MAX_LOG_BYTES) {
          log.live = null;
          return [];
        }
        const events: LiveLogEvent[] = [];
        const reader = log.live?.reader ?? liveLogReader(match.discipline);
        if (!reader) return events;
        const live = log.live ?? {
          match, reader, decoder: new TextDecoder(), offset: 0, old: false, told: { at: 0, offset: 0, finished: false },
          settled: 0
        };
        const settle = () => {
          if (live.settled === live.offset) return [];
          live.settled = live.offset;
          return live.reader.settle();
        };
        if (live.old) return events;
        if (live.offset === entry.size) return quiet ? settle() : events;
        try {
          const file = await entry.handle.getFile();
          const readTo = async (end: number) => {
            const bytes = await file.slice(live.offset, end).arrayBuffer();
            live.offset += bytes.byteLength;
            events.push(...live.reader.push(live.decoder.decode(bytes, { stream: true })));
          };
          if (!log.live) {
            await readTo(Math.min(log.firstSize, entry.size));
            settle();
            live.old = live.reader.finished;
          }
          if (!live.old) await readTo(entry.size);
        } catch {
          // The game wrote between the two calls: the next look reads both.
          return [];
        }
        log.live = live;
        if (live.old) return [];
        return quiet ? [...events, ...settle()] : events;
      }

      async function follow(log: TrackedLog, entry: LogFileEntry, match: LiveMatch) {
        for (const { time, report } of await read(log, entry, match, Date.now() - log.since >= QUIET_MS)) {
          // Nothing is read after the end, so a win is never old.
          const news = report.won || log.live!.reader.time - time <= LIVE_NEWS_S;
          if (match.onAir && news) await tell(match, { ...report, log: entry.name });
        }
        const { live } = log;
        // Nothing the game writes after the end changes the state. A room that is left tells it in `finish`.
        if (!live || live.old || live.told.finished || signal.aborted) return;
        const { map, finished, standing } = live.reader;
        if (!finished && (live.offset === live.told.offset || Date.now() - live.told.at < STATE_MS)) return;
        if (!standing || entry.lastModified < newestTold) return;
        newestTold = entry.lastModified;
        live.told = { at: Date.now(), offset: live.offset, finished };
        await tell(match, { log: entry.name, map, ...standing });
      }

      async function send(log: TrackedLog, entry: LogFileEntry, map: string | null) {
        log.tried = true;
        record(entry.name, "uploading", map);
        try {
          const result = await upload(await entry.handle.getFile());
          const failure = result.errors[0];
          if (failure) {
            // Unfinished or invalid: retried only when the file changes again.
            record(entry.name, "rejected", map, { failure: refusedFile(failure) });
            return;
          }
          baseline.set(entry.name, entry);
          tracked.delete(entry.name);
          const missing = result.uploaded[0]?.missing_events ?? [];
          record(entry.name, "uploaded", map, { missing });
          latest.current.onUploaded?.();
          const { t } = latest.current;
          if (missing.length) {
            notify.warning(t("auto.uploadedToast"), { description: t("missingEvents", { missing: missing.join("_") }) });
          } else {
            notify.success(t("auto.uploadedToast"), { description: t("auto.uploadedToastDescription", { name: entry.name }) });
          }
        } catch (cause) {
          if (cause instanceof ApiError && cause.status === 403) {
            // No right to upload here: asking again changes nothing.
            record(entry.name, "rejected", map, { failure: cause });
            return;
          }
          // Transport failure says nothing about the file: try again after another quiet window.
          Object.assign(log, { tried: false, since: Date.now() });
          record(entry.name, "failed", map);
        }
      }

      async function run() {
        let started = false;
        while (!signal.aborted) {
          if (!(await ensurePermission(folder, tick, signal))) return;
          const { live } = latest.current;
          if (!live?.onAir) refused = false;
          try {
            const files = await listLogFiles(folder);
            store.setState({ status: "watching", error: null });
            // Point of no history: whatever is in the folder now is left alone.
            if (!started) for (const file of files) baseline.set(file.name, file);
            started = true;
            const now = Date.now();
            for (const file of files) {
              if (signal.aborted) return;
              const stamp = stampOf(file);
              const old = baseline.get(file.name);
              if (old && stampOf(old) === stamp) continue;
              const known = tracked.get(file.name);
              const grew = known?.stamp !== stamp;
              const seen: TrackedLog = known ?? {
                stamp,
                firstSize: old?.size ?? file.size,
                since: now,
                tried: false,
                live: null
              };
              tracked.set(file.name, seen);
              if (grew) Object.assign(seen, { stamp, since: now, tried: false });
              if (live) await follow(seen, file, live);
              // Kept while there is no match to tell of: read again from the start, the log would tell the same twice.
              const reading = live && seen.live;
              const map = reading?.reader.map ?? null;
              if (grew) {
                record(file.name, "waiting", map);
                continue;
              }
              if (seen.tried || !latest.current.uploads) continue;
              // The log itself says whether the map is over.
              if (reading && !reading.reader.finished) continue;
              if (now - seen.since < QUIET_MS) continue;
              await send(seen, file, map);
            }
          } catch (cause) {
            // A revoked grant loops back to ensurePermission; anything else is shown and retried.
            if (directoryErrorCode(cause) !== "permission") store.setState({ status: "error", error: cause });
          }
          for (let left = live ? LIVE_POLL_TICKS : POLL_TICKS; left > 0 && !signal.aborted; left -= 1) await tick();
        }
      }

      /**
       * The caster may end the match right after its last map, and the game goes on
       * writing the final statistics. Runs under the lock: the next watcher must not
       * take those rows for a log of its own match. It lasts as long as the page: a
       * tab closed before the file is quiet uploads nothing.
       * shortcut: a log already over when the next watcher starts is never sent. A map
       * outlasts this wait unless uploads hang for minutes; then take the next room's
       * baseline when it asks for the lock.
       */
      async function finish() {
        if (tracked.size === 0) return;
        const { uploads } = latest.current;
        const end = new AbortController();
        const pause = startClock(end.signal);
        try {
          for (const entry of await listLogFiles(folder)) {
            const log = tracked.get(entry.name);
            // Only a log that was followed is known to have ended.
            if (!log?.live || log.tried) continue;
            await read(log, entry, log.live.match, true);
            if (!log.live?.reader.finished || log.live.old) continue;
            const { match, reader, told } = log.live;
            const { map, standing } = reader;
            const untold = standing && !told.finished && entry.lastModified >= newestTold;
            const report = untold && castMatchService
              .reportLive(match.workspaceId, match.encounterId, { log: entry.name, map, ...standing })
              .catch(() => undefined);
            if (!uploads) {
              await report;
              continue;
            }
            let last = entry;
            let since = stampOf(entry) === log.stamp ? log.since : Date.now();
            while (Date.now() - since < QUIET_MS) {
              await pause();
              const { lastModified, size } = await entry.handle.getFile();
              const next = { ...entry, lastModified, size };
              if (stampOf(next) !== stampOf(last)) since = Date.now();
              last = next;
            }
            await Promise.all([report, send(log, last, map)]);
          }
        } finally {
          end.abort();
        }
      }

      await run();
      await finish();
    }

    navigator.locks
      .request(LOCK_NAME, { signal }, async () => {
        store.setState({ holder: instance, status: "watching", error: null, entries: [], target });
        try {
          await watch(handle);
        } finally {
          if (store.getState().holder === instance) store.setState({ holder: null, grant: null, target: null });
        }
      })
      // AbortError: unmounted while another tab held the lock.
      .catch(() => undefined);
    return () => controller.abort();
  }, [handle, accountId, scopeKey, instance]);
}
