"use client";

import { useContext, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

import { AirPressContext, CastButton, isFocusLost } from "./CastButton";
import type { Step } from "./steps";

/** What goes on and the one press that comes next. */
export function NextStep({
  workspaceId,
  onAirId,
  step,
  className
}: Readonly<{ workspaceId: number; onAirId: number | null; step: Step; className?: string }>) {
  const t = useTranslations("cast.panel.step");
  const { hint, action } = step;
  const offered = action !== null;
  const line = useRef<HTMLParagraphElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const airPressRef = useContext(AirPressContext);
  // The caster's own press has put this step here in place of the button he pressed.
  useEffect(() => {
    const press = airPressRef.current;
    airPressRef.current = null;
    if (press?.encounter_id === onAirId && isFocusLost()) (button.current ?? line.current)?.focus();
  }, [airPressRef, onAirId]);
  const pressed = useRef(false);
  // The press that leaves nothing to offer takes the button away, and the keyboard's place on the page with it.
  useEffect(() => {
    if (!offered && pressed.current && isFocusLost()) line.current?.focus();
    pressed.current = false;
  }, [offered]);
  return (
    <div className={cn("space-y-3", className)} onClickCapture={() => (pressed.current = true)}>
      <p ref={line} tabIndex={-1} role="status" className="text-body wrap-anywhere outline-none">
        {hint.map(({ key, values }) => t(key, values)).join(" ")}
      </p>
      {action ? (
        <CastButton
          ref={button}
          workspaceId={workspaceId}
          update={action.update}
          variant="default"
          className="min-h-18 w-full rounded-xl px-4 font-display text-heading font-bold pointer-coarse:min-h-18"
        >
          {t(`action.${action.label}`)}
        </CastButton>
      ) : null}
    </div>
  );
}
