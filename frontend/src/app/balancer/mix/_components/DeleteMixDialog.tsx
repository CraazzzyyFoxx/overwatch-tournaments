"use client";

import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";

/** The one irreversible act on a mix, behind the same words wherever an admin reaches it from. */
export function DeleteMixDialog({
  open,
  onOpenChange,
  name,
  deleting,
  onDeleteMix
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  deleting: boolean;
  onDeleteMix: () => void;
}>) {
  const t = useTranslations("mixes.header");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      intent={{
        title: t("deleteTitle"),
        description: t("deleteDescription", { name }),
        confirmLabel: t("deleteConfirm"),
        tone: "danger"
      }}
      pending={deleting}
      onConfirm={() => {
        onOpenChange(false);
        onDeleteMix();
      }}
    />
  );
}
