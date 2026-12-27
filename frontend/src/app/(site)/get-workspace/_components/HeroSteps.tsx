/** The three steps from the form to a listed community, side by side under it. The list numbers them for assistive tech. */
export function HeroSteps({
  label,
  steps
}: Readonly<{ label: string; steps: readonly { title: string; text: string }[] }>) {
  return (
    <ol aria-label={label} className="grid gap-x-8 gap-y-5 lg:grid-cols-3">
      {steps.map((step, index) => (
        <li key={step.title} className="flex gap-3">
          <span
            aria-hidden
            className="grid size-7 shrink-0 place-items-center rounded-lg bg-[color:var(--aqt-overlay-4)] font-display text-caption font-bold"
          >
            {index + 1}
          </span>
          <div className="min-w-0">
            <b className="text-ui font-semibold text-[color:var(--aqt-fg)]">{step.title}</b>
            <p className="mt-0.5 text-pretty text-body text-[color:var(--aqt-fg-muted)]">{step.text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
