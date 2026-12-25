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
import type { PickBanKind } from "@/types/tournament.types";

import { ItemToggles, type CatalogueItem } from "./ItemToggles";

/**
 * A button that opens the whole catalog to choose from; nothing changes until the choice is applied. Without a `label`
 * there is no button: the dialog is open from the start, and `onClose` takes it away.
 */
export function ItemsDialog({
  kind,
  items,
  chosen,
  label,
  title,
  description,
  disabled,
  onApply,
  onClose
}: Readonly<{
  kind: PickBanKind;
  items: readonly CatalogueItem[];
  chosen: readonly number[];
  /** The button's text. */
  label?: string;
  title: string;
  description: string;
  disabled?: boolean;
  onApply: (chosen: number[]) => void;
  onClose?: () => void;
}>) {
  const t = useTranslations("pickBan.admin.items");
  const [draft, setDraft] = useState<readonly number[] | null>(label == null ? chosen : null);
  function close() {
    setDraft(null);
    onClose?.();
  }

  return (
    <>
      {label == null ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => setDraft(chosen)}
        >
          {label}
        </Button>
      )}
      <Dialog open={draft != null} onOpenChange={(open) => (open ? undefined : close())}>
        <DialogContent variant="panel" className="max-w-3xl">
          <DialogHeader variant="panel">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="@container min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <ItemToggles
              kind={kind}
              items={items}
              chosen={draft ?? []}
              wholeGroups
              onChange={setDraft}
            />
          </div>
          <DialogFooter variant="panel">
            <Button type="button" variant="ghost" onClick={close}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              disabled={draft?.length === 0}
              onClick={() => {
                onApply([...(draft ?? [])]);
                close();
              }}
            >
              {t("apply", { count: draft?.length ?? 0 })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
