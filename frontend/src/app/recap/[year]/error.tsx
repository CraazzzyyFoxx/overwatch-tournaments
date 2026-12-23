"use client";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { copy } from "./copy";
import s from "./recap.module.css";

/** A render crash inside the story: its own card instead of the site's error shell, which this route does not use. */
export default function RecapError({
  retry
}: Readonly<{ error: Error & { digest?: string }; retry: () => void }>) {
  return (
    <main className={s.stage} lang="ru">
      <div className={s.stateWrap}>
        <div className={s.state} role="alert">
          <h1 className={s.stateTitle}>{copy.errorTitle}</h1>
          <p className={s.stateText}>{copy.errorText}</p>
          <div className={s.actions}>
            <Button variant="ghost" className={s.cta} data-primary onClick={retry}>
              {copy.retry}
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
