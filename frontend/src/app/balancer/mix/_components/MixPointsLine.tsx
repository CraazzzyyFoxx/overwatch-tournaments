"use client";

import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "next-intl";
import { Check, X } from "lucide-react";

import { MAX_POINTS_PER_WIN } from "@/components/account-settings/mix-balancer-prefs";
import { NumberInput } from "@/components/ui/number-input";
import { cn } from "@/lib/utils";
import type { CustomGame } from "@/services/custom-game.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

/** What "Turn on" offers. */
const SUGGESTED_POINTS = 50;

/** Beside the text on a wide screen, tall enough for a thumb on a phone. */
const CONTROL_CLASS = "h-7 shrink-0 max-sm:h-10";

const win = (chunks: ReactNode) => <b className="font-semibold tabular-nums text-success">{chunks}</b>;
const loss = (chunks: ReactNode) => <b className="font-semibold tabular-nums text-danger">{chunks}</b>;

/**
 * What the next recorded result does to the ranks, in one line, and for the host the number itself, edited in place.
 * The same line stands above the result buttons and in the mix settings. The number is the host's own for this game,
 * so a co-host reads it and whose it is.
 */
export function MixPointsLine({
  game,
  onSetPoints,
  onLeave
}: Readonly<{
  game: CustomGame;
  /** `null` for anyone but the host. A rejected promise keeps the editor open with the typed number. */
  onSetPoints: ((points: number) => Promise<unknown>) | null;
  /** Called before the account settings open: a panel holding this line closes first, one modal at a time. */
  onLeave?: () => void;
}>) {
  const t = useTranslations("mixes.points");
  const tEdit = useTranslations("kit.inlineEdit");
  const openAccountSettings = useAccountSettingsModalStore((store) => store.open);
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  /** `undefined` while the line is read; `null` is an emptied field. */
  const [draft, setDraft] = useState<number | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const { points_per_win: points, rating_mode: mode } = game.settings;

  const close = () => {
    flushSync(() => setDraft(undefined));
    opener.current?.focus();
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const next = Math.min(MAX_POINTS_PER_WIN, draft ?? 0);
    if (next !== points && onSetPoints != null) {
      setSaving(true);
      try {
        await onSetPoints(next);
      } catch {
        // The mutation says why; the number stays to be tried again.
        return;
      } finally {
        setSaving(false);
      }
    }
    close();
  };

  if (mode === "ranker") {
    return (
      <Line text={t("ranker")} wrap>
        {onSetPoints != null ? (
          <Button
            type="button"
            variant="link"
            size="inline"
            className={CONTROL_CLASS}
            onClick={() => {
              onLeave?.();
              openAccountSettings("mixes");
            }}
          >
            {t("rankerSettings")}
          </Button>
        ) : null}
      </Line>
    );
  }

  if (draft !== undefined && onSetPoints != null) {
    return (
      <form
        // The settings sheet leaves Escape to the open editor.
        data-inline-editor
        className="flex flex-col gap-1 text-caption text-[color:var(--aqt-fg-muted)]"
        onSubmit={(event) => void save(event)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) close();
        }}
      >
        <div className="flex flex-wrap items-center gap-1">
          <label htmlFor={`${id}-field`} className="mr-1.5">
            {t("label")}
          </label>
          <NumberInput
            id={`${id}-field`}
            aria-describedby={`${id}-hint`}
            autoFocus
            integer
            min={0}
            max={MAX_POINTS_PER_WIN}
            value={draft}
            onValueChange={setDraft}
            // Not `disabled`: that would drop the focus a refused save still needs.
            readOnly={saving}
            size="sm"
            className="h-7 w-20 max-sm:h-10"
          />
          <Button
            type="submit"
            size="icon-sm"
            variant="ghost"
            className="max-sm:size-10"
            aria-label={tEdit("save", { label: t("label") })}
          >
            {saving ? <Spinner /> : <Check aria-hidden="true" />}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="max-sm:size-10"
            disabled={saving}
            aria-label={tEdit("cancel", { label: t("label") })}
            onClick={close}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        <p id={`${id}-hint`} className="text-label text-[color:var(--aqt-fg-dim)]">
          {t("hint", { max: MAX_POINTS_PER_WIN })}
        </p>
      </form>
    );
  }

  return (
    <Line
      id={`${id}-line`}
      text={points > 0 ? t.rich("on", { points, win, loss }) : t("off")}
      wrap={onSetPoints == null}
    >
      {onSetPoints != null ? (
        <Button
          ref={opener}
          type="button"
          variant="link"
          size="inline"
          className={CONTROL_CLASS}
          aria-describedby={`${id}-line`}
          onClick={() => setDraft(points > 0 ? points : SUGGESTED_POINTS)}
        >
          {t(points > 0 ? "change" : "enable")}
        </Button>
      ) : (
        <span>{game.host_display_name ? t("setBy", { name: game.host_display_name }) : t("setByHost")}</span>
      )}
    </Line>
  );
}

function Line({
  id,
  text,
  wrap = false,
  children
}: Readonly<{
  id?: string;
  text: ReactNode;
  /** What follows is a sentence of its own and takes the next line where there is no room; a short button never does. */
  wrap?: boolean;
  children?: ReactNode;
}>) {
  return (
    <div
      className={cn(
        "flex min-h-7 items-center gap-x-3 text-caption text-[color:var(--aqt-fg-muted)]",
        wrap && "flex-wrap"
      )}
    >
      <p id={id} className="text-balance">
        {text}
      </p>
      {children}
    </div>
  );
}
