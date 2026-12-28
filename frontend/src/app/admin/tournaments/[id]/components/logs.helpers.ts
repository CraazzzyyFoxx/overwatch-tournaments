import type { LogOperationErrorCode, LogProcessingRecord } from "@/types/admin.types";

export function getLogFileName(filename: string) {
  return filename.split(/[\\/]/).at(-1) ?? filename;
}

/** Refusal codes a stored job can carry; each has an `adminErrors` message without values. */
export const LOG_OPERATION_ERROR_CODES: readonly LogOperationErrorCode[] = [
  "expected_revision_required",
  "stale_revision",
  "stale_binding",
  "binding_mismatch",
  "binding_map_mismatch",
  "replace_map_unconfirmed",
  "identity_conflict",
  "invalid_team_map",
  "binding_target_not_found",
  "ingest_busy",
  "ingest_pending",
  "reparse_required",
  "job_not_done"
];

/**
 * What the row's retry control does: a done job is replaced only by an explicit reparse that carries the
 * revision this row showed, and only while it is still its game's current evidence.
 */
export function getRetryKind(record: LogProcessingRecord): "retry" | "reparse" | null {
  if (record.status === "processing") return null;
  if (record.status !== "done") return "retry";
  return record.is_current_provenance && record.observation_revision != null ? "reparse" : null;
}

/** Reparse request with the revision captured from the row; plain retries send no precondition. */
export function retryRequestFor(record: LogProcessingRecord) {
  return getRetryKind(record) === "reparse"
    ? { reparse: true, expected_revision: record.observation_revision! }
    : undefined;
}
