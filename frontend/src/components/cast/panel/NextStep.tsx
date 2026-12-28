"use client";

import { useContext, useEffect, useId, useRef } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { Switch } from "@/components/ui/switch";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { cn } from "@/lib/utils";

import { AirPressContext, CastButton, isFocusLost, targetClass } from "./CastButton";
import type { Step } from "./steps";
import { useAutopilot, type AutopilotChoice } from "./useAutopilot";

/** What goes on and the one press that comes next. */
export function NextStep({
  state,
  onAirId,
  step,
  autopilot,
  className
}: Readonly<{
  state: ReceivedCastState;
  onAirId: number | null;
  step: Step;
  /** `null` while there is no match for it. */
  autopilot: AutopilotChoice | null;
  className?: string;
}>) {
  const t = useTranslations("cast.panel.step");
  const tAutopilot = useTranslations("cast.panel.autopilot");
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
  const { left, hold } = useAutopilot({
    on: autopilot?.on ?? false,
    action,
    state,
    // The caster's own button, so a failure and a wait look the same whoever pressed.
    press: () => {
      const focused = !isFocusLost();
      button.current?.click();
      // Whoever has no place on the page is not taken to one by a press he did not make.
      pressed.current = focused;
    }
  });
  const counting = left !== null;
  const skipFocused = useRef(false);
  // The time ran out, or the step changed, under the caster who was about to say no.
  useEffect(() => {
    if (!counting && skipFocused.current && isFocusLost()) line.current?.focus();
    if (!counting) skipFocused.current = false;
  }, [counting]);
  return (
    <div className={cn("space-y-3", className)}>
      <p ref={line} tabIndex={-1} role="status" className="text-body wrap-anywhere outline-none">
        {hint.map(({ key, values }) => t(key, values)).join(" ")}
        {counting ? <span className="sr-only"> {tAutopilot("soon")}</span> : null}
      </p>
      {action ? (
        <div
          onClickCapture={() => {
            pressed.current = true;
            hold();
          }}
        >
          <CastButton
            ref={button}
            workspaceId={state.workspace_id}
            update={action.update}
            variant="default"
            className="min-h-18 w-full rounded-xl px-4 font-display text-heading font-bold pointer-coarse:min-h-18"
          >
            <span>
              {t(`action.${action.label}`)}
              {/* The line above has said it once: a name that changes every second would be read out every second. */}
              {counting ? (
                <span aria-hidden className="aqt-tnum">
                  {" "}
                  {tAutopilot("in", { seconds: left })}
                </span>
              ) : null}
            </span>
          </CastButton>
        </div>
      ) : null}
      {counting ? (
        <Button
          variant="outline"
          className={cn(targetClass, "w-full")}
          onFocus={() => (skipFocused.current = true)}
          onBlur={() => (skipFocused.current = false)}
          onClick={() => {
            hold();
            button.current?.focus();
          }}
        >
          {tAutopilot("skip")}
        </Button>
      ) : null}
      {autopilot ? <AutopilotSwitch autopilot={autopilot} /> : null}
    </div>
  );
}

function AutopilotSwitch({ autopilot }: Readonly<{ autopilot: AutopilotChoice }>) {
  const t = useTranslations("cast.panel.autopilot");
  const id = useId();
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="flex min-h-10 flex-1 cursor-pointer items-center text-body pointer-coarse:min-h-11">
          {t("switch")}
        </label>
        <Switch id={id} aria-describedby={`${id}-hint`} checked={autopilot.on} onCheckedChange={autopilot.turn} />
      </div>
      <p id={`${id}-hint`} className="text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere">
        {t("hint")}
      </p>
    </div>
  );
}
