"use client";

import { useId } from "react";
import { useLocale, useTranslations } from "next-intl";

import { startState } from "@/app/balancer/mix/mix-activity";
import { DateTimePicker } from "@/components/ui/date-picker";
import { useMinuteClock } from "@/hooks/useMinuteClock";

const MINUTE_MS = 60_000;

/**
 * The browser's own zone on the picked day (now without one), the zone the picker works in. Not the generic name:
 * browsers carry the city names in English only.
 */
const zoneName = (locale: string, value: string) =>
  new Intl.DateTimeFormat(locale, { timeZoneName: "short" })
    .formatToParts(value ? new Date(value) : undefined)
    .find((part) => part.type === "timeZoneName")?.value ?? "";

/**
 * When a mix begins: the day, the hour and one line saying whose hour it is and whether a reminder goes out. The
 * caller keeps the picker's local wall clock (or the stored ISO time) and sends `toInstant` of it, never while
 * `onInvalidTimeChange` says the typed hour is not one.
 */
export function MixStartField({
  value,
  onChange,
  onInvalidTimeChange,
  disabled,
  saved = false,
  error = null
}: Readonly<{
  value: string;
  onChange: (value: string) => void;
  onInvalidTimeChange: (invalid: boolean) => void;
  disabled?: boolean;
  /** The time is the mix's own already: right once it has passed, and set too long ago to say if it has a reminder. */
  saved?: boolean;
  /** The typed hour is not a time, or the caller refused the start as past, ahead of this field's own clock. */
  error?: "time" | "past" | null;
}>) {
  const t = useTranslations("mixes.start");
  const locale = useLocale();
  const clock = useMinuteClock();
  const noteId = useId();
  // The clock stands at the start of its minute; count the minute as gone, or a time exactly 30 minutes ahead would
  // promise a reminder the server no longer plans.
  const state = saved || clock === null ? "ok" : startState(value, clock + MINUTE_MS - 1);
  const problem = error ?? (state === "past" ? "past" : null);
  const zone = zoneName(locale, value);

  return (
    <div role="group" aria-label={t("label")} aria-describedby={noteId} className="min-w-0 space-y-2">
      <DateTimePicker
        id="pickup-start"
        timeId="pickup-start-time"
        dateLabel={t("date")}
        timeLabel={t("time")}
        clearLabel={t("clear")}
        minDate={new Date()}
        value={value}
        onChange={onChange}
        onInvalidTimeChange={onInvalidTimeChange}
        disabled={disabled}
      />
      {problem ? (
        <p id={noteId} role="alert" className="text-caption text-destructive">
          {t(problem === "time" ? "invalidTime" : "past")}
        </p>
      ) : (
        <p id={noteId} className="text-caption text-muted-foreground">
          {saved && value ? t("zone", { zone }) : state === "soon" ? t("soon") : t("hint", { zone })}
        </p>
      )}
    </div>
  );
}
