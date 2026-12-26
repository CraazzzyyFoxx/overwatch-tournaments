"use client";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Check, Copy, Share2 } from "lucide-react";
import { useRef, useState } from "react";

import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";

import { copy } from "./copy";
import s from "./recap.module.css";

/**
 * The public community address, ready for Discord. It is only offered once the recap is open: a superuser's preview
 * must not hand out a link nobody else can open yet (`path === null`).
 */
export default function ShareLink({
  path,
  title
}: Readonly<{ path: string | null; title: string }>) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const field = useRef<HTMLInputElement>(null);

  if (path === null) return <p className={s.note}>{copy.sharePreview}</p>;

  const url = `${window.location.origin}${path}`;

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setState("copied");
      notify.success(copy.shareCopied, { id: "recap-share" });
    } catch {
      // No clipboard permission (an embedded browser, plain http): leave the link selected for a manual copy.
      setState("manual");
      field.current?.select();
    }
  };

  const onShare = async () => {
    try {
      await navigator.share({ url, title });
    } catch {
      // The viewer closed the share sheet: nothing to report.
    }
  };

  return (
    <div className={s.share} data-nav-ignore>
      <p className={s.shareTitle}>{copy.shareTitle}</p>
      <Input
        ref={field}
        readOnly
        value={url}
        aria-label={copy.shareTitle}
        className={s.shareField}
        onFocus={(event) => event.currentTarget.select()}
      />
      <div className={s.actions}>
        <Button variant="ghost" className={s.cta} data-primary onClick={onCopy}>
          {state === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {state === "copied" ? copy.shareCopied : copy.shareCopy}
        </Button>
        {typeof navigator !== "undefined" && typeof navigator.share === "function" ? (
          <Button variant="ghost" className={s.cta} onClick={onShare}>
            <Share2 aria-hidden="true" />
            {copy.shareSend}
          </Button>
        ) : null}
      </div>
      <p className={s.note} role="status">
        {state === "manual" ? copy.shareManual : copy.shareText}
      </p>
    </div>
  );
}
