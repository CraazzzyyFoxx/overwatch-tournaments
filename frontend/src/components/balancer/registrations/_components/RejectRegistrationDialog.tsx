"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import type { AdminRegistration } from "@/types/balancer-admin.types";

/** Rejecting one registration, with the words its player will read, if any. */
export default function RejectRegistrationDialog({
  registration,
  pending,
  onClose,
  onReject
}: Readonly<{
  registration: AdminRegistration | null;
  pending: boolean;
  onClose: () => void;
  onReject: (input: { registration: AdminRegistration; reason: string }) => void;
}>) {
  const t = useTranslations("registrationsAdmin.table");
  const [reason, setReason] = useState("");
  // Another registration is being asked about: the last one's reason is not its answer.
  const [asked, setAsked] = useState(registration);
  if (asked !== registration) {
    setAsked(registration);
    setReason("");
  }

  return (
    <ConfirmDialog
      open={registration !== null}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      pending={pending}
      intent={{
        title: t("rejectTitle", {
          name: registration?.primary_handle ?? registration?.display_name ?? t("registration")
        }),
        confirmLabel: t("rejectConfirm"),
        tone: "danger",
        description: (
          <div className="space-y-3">
            <p>{t("rejectDescription")}</p>
            <Label className="grid gap-1.5 text-sm">
              {t("rejectReason")}
              <Input
                maxLength={1000}
                disabled={pending}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </Label>
          </div>
        )
      }}
      onConfirm={() => {
        if (registration) onReject({ registration, reason: reason.trim() });
      }}
    />
  );
}
