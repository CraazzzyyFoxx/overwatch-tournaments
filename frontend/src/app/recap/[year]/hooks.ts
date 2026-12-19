"use client";

import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import type { Outcome } from "./api";

const REDUCED = "(prefers-reduced-motion: reduce)";

function subscribeReduced(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(REDUCED);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const reducedNow = () =>
  typeof window.matchMedia === "function" && window.matchMedia(REDUCED).matches;

/** The viewer's motion preference, live: flipping it in system settings takes effect without a reload. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, reducedNow, () => false);
}

export type Resource<T> = Outcome<T> | { status: "idle" | "loading" };

/**
 * One request per `key`, cached for the life of the page so flipping between "mine" and "community" or back to a
 * scope already seen is instant. `key === null` means "nothing to ask yet". A failed request is not cached:
 * `reload` asks again. A superseded request is aborted and never lands.
 */
export function useResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<Outcome<T>>
): { resource: Resource<T>; reload: () => void; update: (data: T) => void } {
  const [cache] = useState(() => new Map<string, T>());
  const [settled, setSettled] = useState<{
    key: string;
    attempt: number;
    outcome: Outcome<T>;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const run = useEffectEvent(load);

  useEffect(() => {
    if (key === null || cache.has(key)) return;
    const controller = new AbortController();
    run(controller.signal).then(
      (outcome) => {
        if (controller.signal.aborted) return;
        if (outcome.status === "ready") cache.set(key, outcome.data);
        setSettled({ key, attempt, outcome });
      },
      () => undefined
    );
    return () => controller.abort();
  }, [key, attempt, cache]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  let resource: Resource<T> = { status: "loading" };
  if (key === null) resource = { status: "idle" };
  else if (cache.has(key)) resource = { status: "ready", data: cache.get(key) as T };
  else if (settled && settled.key === key && settled.attempt === attempt)
    resource = settled.outcome;
  function update(data: T) {
    if (key === null) return;
    cache.set(key, data);
    setSettled({ key, attempt, outcome: { status: "ready", data } });
  }
  return { resource, reload, update };
}
