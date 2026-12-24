"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { STYLE_NAME_MAX } from "./style-names";

/** What happened to the stored style while its scenes were being edited here. */
export type Recovery = "conflict" | "deleted";

/**
 * The edits cannot be saved over the stored style any more. Closing the dialog
 * keeps them on the canvas; while a way out is being taken it stays, so nothing
 * can be drawn that the way out would lose.
 */
export function RecoveryDialog({
  recovery,
  name,
  loading,
  saving,
  onClose,
  onLoad,
  onSaveAsNew
}: Readonly<{
  /** `null` is closed. */
  recovery: Recovery | null;
  name: string;
  loading: boolean;
  saving: boolean;
  onClose: () => void;
  onLoad: () => void;
  onSaveAsNew: (name: string) => void;
}>) {
  const t = useTranslations("cast.editor.recovery");
  const [draft, setDraft] = useState<string | null>(null);
  const newName = draft ?? t("copyName", { name }).slice(0, STYLE_NAME_MAX);

  const busy = loading || saving;

  return (
    <Dialog open={recovery !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t(`${recovery ?? "conflict"}.title`)}</DialogTitle>
          <DialogDescription>{t(`${recovery ?? "conflict"}.description`)}</DialogDescription>
        </DialogHeader>
        <form
          id="cast-save-as-new"
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            onSaveAsNew(newName.trim());
          }}
        >
          <Label htmlFor="cast-new-name">{t("newName")}</Label>
          <Input
            id="cast-new-name"
            value={newName}
            maxLength={STYLE_NAME_MAX}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
        </form>
        <DialogFooter>
          {recovery === "deleted" ? null : (
            <Button variant="outline" loading={loading} disabled={saving} onClick={onLoad}>
              {t("load")}
            </Button>
          )}
          <Button
            type="submit"
            form="cast-save-as-new"
            loading={saving}
            disabled={loading || newName.trim() === ""}
          >
            {t("saveAsNew")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
