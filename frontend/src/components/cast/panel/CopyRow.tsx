"use client";

import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";

/** A value to paste elsewhere; it can be selected by hand where the clipboard is closed to the page. */
export function CopyRow({
  label,
  size,
  value,
  what
}: Readonly<{
  label?: string;
  /** What to set as the source's width and height. */
  size?: string;
  value: string;
  /** Names the button: a list has many of them. */
  what: string;
}>) {
  const t = useTranslations("cast.panel.setup");
  const copy = () =>
    navigator.clipboard
      .writeText(value)
      .then(() => notify.success(t("copied")))
      .catch(() => notify.error(t("copyFailed")));
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        {label ? (
          <p className="text-caption font-medium wrap-anywhere">
            {label}
            {size ? <span className="aqt-tnum font-normal text-[color:var(--aqt-fg-muted)]"> {size}</span> : null}
          </p>
        ) : null}
        <code className="block font-mono text-caption wrap-anywhere text-[color:var(--aqt-fg-muted)] select-all">
          {value}
        </code>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="pointer-coarse:min-h-11"
        aria-label={t("copyFor", { what })}
        onClick={() => void copy()}
      >
        {t("copy")}
      </Button>
    </div>
  );
}
