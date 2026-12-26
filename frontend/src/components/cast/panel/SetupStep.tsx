import type { ReactNode } from "react";

/** One step of the OBS setup; a game's module brings its own. */
export function SetupStep({ title, text, children }: Readonly<{ title: string; text?: string; children?: ReactNode }>) {
  return (
    <li className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-ui font-semibold">{title}</h3>
        {text ? <p className="text-body text-[color:var(--aqt-fg-muted)] wrap-anywhere">{text}</p> : null}
      </div>
      {children}
    </li>
  );
}
