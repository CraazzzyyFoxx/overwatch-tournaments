"use client";

import { Snowflake } from "lucide-react";
import type { ReactNode } from "react";

import { copy } from "./copy";
import s from "./recap.module.css";

/** Every non-story state (login gate, nothing to show, failure) shares one frosted card. */
export function StateScreen({
  title,
  text,
  actions,
  role = "status"
}: Readonly<{ title: string; text?: string; actions?: ReactNode; role?: "status" | "alert" }>) {
  return (
    <div className={s.state} role={role}>
      <Snowflake aria-hidden="true" className={s.stateIcon} />
      <h1 className={s.stateTitle}>{title}</h1>
      {text ? <p className={s.stateText}>{text}</p> : null}
      {actions ? <div className={s.actions}>{actions}</div> : null}
    </div>
  );
}

/** Skeleton of the story card: same footprint as the real thing, so nothing jumps when the data lands. */
export function LoadingCard() {
  return (
    <div className={s.card} role="status" aria-busy="true" aria-label={copy.loading}>
      <div className={s.progress} aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i} className={s.segment} />
        ))}
      </div>
      <div className={s.skeleton} aria-hidden="true">
        <span data-size="kicker" />
        <span data-size="title" />
        <span data-size="line" />
        <span data-size="block" />
      </div>
      <p className={s.sr}>{copy.loading}</p>
    </div>
  );
}
