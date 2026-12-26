import { afterEach, expect, it, vi } from "vitest";

import { settleAll } from "./settle-all";

afterEach(() => {
  vi.useRealTimers();
});

it("fails with the first refusal, but not before every write has its answer", async () => {
  vi.useFakeTimers();
  const slow = Promise.withResolvers<string>();
  setTimeout(slow.resolve, 100, "written");
  const refusal = new Error("stage is locked");
  const refused = vi.fn();
  void settleAll([Promise.reject(refusal), slow.promise]).catch(refused);

  await vi.advanceTimersByTimeAsync(99);
  expect(refused).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  expect(refused).toHaveBeenCalledExactlyOnceWith(refusal);
});

it("answers with every result in order", async () => {
  expect(await settleAll([Promise.resolve(1), Promise.resolve(2)])).toEqual([1, 2]);
});
