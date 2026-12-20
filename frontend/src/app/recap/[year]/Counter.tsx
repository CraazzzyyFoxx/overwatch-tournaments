"use client";

import { useLayoutEffect, useRef } from "react";

import { formatInt } from "./format";
import { useReducedMotion } from "./hooks";
import s from "./recap.module.css";

/**
 * A number that counts up when its slide appears. The animated digits are hidden from assistive technology; the
 * final value sits next to them as plain text, so a screen reader never hears 0, 3, 17, 42 on the way.
 */
export default function Counter({
  value,
  delay = 0,
  duration = 1500,
  className
}: Readonly<{ value: number; delay?: number; duration?: number; className?: string }>) {
  const reduced = useReducedMotion();
  const digits = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const node = digits.current;
    if (!node) return;
    if (reduced || value <= 0) {
      node.textContent = formatInt(value);
      return;
    }
    node.textContent = formatInt(0);
    const started = performance.now() + delay;
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - started) / duration));
      node.textContent = formatInt(value * (1 - (1 - t) ** 4));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reduced, delay, duration]);

  return (
    <span className={className}>
      <span ref={digits} aria-hidden="true" data-counter />
      <span className={s.sr}>{formatInt(value)}</span>
    </span>
  );
}
