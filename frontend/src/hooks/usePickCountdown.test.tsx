// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import type { DraftPick } from "@/types/draft.types";

import { usePickCountdown } from "./usePickCountdown";

afterEach(() => {
  vi.useRealTimers();
});

it("starts from the new deadline after a resume, never with the pause on top", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00Z") });
  const seen: (string | null)[] = [];
  function Clock({ pick }: Readonly<{ pick: Partial<DraftPick> }>) {
    seen.push(usePickCountdown(pick as DraftPick, pick.clock_remaining_ms != null).text);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const deadline = (seconds: number) => ({ clock_expires_at: new Date(Date.now() + seconds * 1000).toISOString() });

  act(() => root.render(<Clock pick={deadline(42)} />));
  act(() => root.render(<Clock pick={{ clock_expires_at: null, clock_remaining_ms: 42_000 }} />));
  vi.setSystemTime(Date.now() + 600_000);
  act(() => root.render(<Clock pick={deadline(42)} />));
  expect(new Set(seen)).toEqual(new Set(["0:42"]));

  act(() => void vi.advanceTimersByTime(2_000));
  expect(seen.at(-1)).toBe("0:40");
  act(() => root.unmount());
});
