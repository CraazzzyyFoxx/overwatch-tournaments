import { castQueryKeys } from "@/lib/cast/query-keys";
import type { CastStyle, CastStyleDocument } from "@/types/cast.types";
import type { EditorState } from "./editor-state";

/** Edits the server does not have yet, with everything needed to go on with them. */
export interface Draft {
  /** The style as it was opened: a deleted one can only be shown from here. */
  style: CastStyle;
  state: EditorState;
  /** The stored revision the edits are based on. */
  revision: number;
}

/**
 * Unsaved scenes for as long as the page lives. The browser's Back leaves the
 * editor without asking anyone; opening the style again continues where it was.
 */
const drafts = new Map<string, Draft>();
const keyOf = (workspaceId: number, styleId: number) => `${workspaceId}:${styleId}`;

export const readDraft = (workspaceId: number, styleId: number) =>
  drafts.get(keyOf(workspaceId, styleId));

export const keepDraft = (workspaceId: number, draft: Draft) =>
  void drafts.set(keyOf(workspaceId, draft.style.id), draft);

export const dropDraft = (workspaceId: number, styleId: number) =>
  void drafts.delete(keyOf(workspaceId, styleId));

/** The document is stored now, under this style or as another one; edits made since are kept. */
export function dropDraftOf(workspaceId: number, styleId: number, stored: CastStyleDocument) {
  if (readDraft(workspaceId, styleId)?.state.document === stored) dropDraft(workspaceId, styleId);
}

/** Marks the save of one style, so that opening it again can wait for the answer. */
export const styleSaveKey = (workspaceId: number, styleId: number) =>
  [...castQueryKeys.style(workspaceId, styleId), "save"] as const;

/** A save can be answered after its editor was left: what it sent is no longer unsaved. */
export function settleDraft(workspaceId: number, sent: CastStyleDocument, stored: CastStyle) {
  dropDraftOf(workspaceId, stored.id, sent);
  const draft = readDraft(workspaceId, stored.id);
  if (draft) {
    keepDraft(workspaceId, {
      style: stored,
      state: { ...draft.state, saved: sent },
      revision: stored.revision
    });
  }
}
