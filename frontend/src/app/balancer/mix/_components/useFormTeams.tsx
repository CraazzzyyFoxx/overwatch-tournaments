"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";

/**
 * How teams get formed: one lobby by the balancer or as a captain draft, or every lobby at once out of the whole mix
 * (`shuffle` by the balancer, `split` as drafts).
 */
export type FormKind = "balance" | "draft" | "shuffle" | "split";

/**
 * Forming teams anew replaces the lineup on screen. If nobody recorded what it played, its result is about to be
 * lost, and that is the one case that asks first; otherwise `form` runs at once.
 */
export function useFormTeams(atRisk: boolean): {
  form: (kind: FormKind, run: () => void) => void;
  dialog: ReactNode;
} {
  const t = useTranslations("mixes.lobbies");
  const tRoom = useTranslations("mixes.room");
  const [open, setOpen] = useState(false);
  // Kept after the dialog closes so its text does not flip during the close animation.
  const [asked, setAsked] = useState<{ kind: FormKind; run: () => void }>({ kind: "balance", run: () => {} });

  const words = {
    balance: [t("rebalanceTitle"), t("rebalanceDescription"), t("rebalanceConfirm")],
    draft: [tRoom("draftReformTitle"), tRoom("draftReformDescription"), tRoom("draftReformConfirm")],
    shuffle: [t("shuffleTitle"), t("shuffleDescription"), t("shuffleConfirm")],
    split: [t("splitTitle"), t("splitDescription"), t("splitConfirm")],
  } satisfies Record<FormKind, [string, string, string]>;
  const [title, description, confirmLabel] = words[asked.kind];

  return {
    form: (kind, run) => {
      if (!atRisk) {
        run();
        return;
      }
      setAsked({ kind, run });
      setOpen(true);
    },
    dialog: (
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        intent={{ title, description, confirmLabel, tone: "danger" }}
        onConfirm={() => {
          setOpen(false);
          asked.run();
        }}
      />
    ),
  };
}
