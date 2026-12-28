// @vitest-environment happy-dom
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readAfresh } from "./read-afresh";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function watch(client: QueryClient, key: string) {
  let version = 0;
  const read = vi.fn(async () => ++version);
  const stop = new QueryObserver(client, { queryKey: [key], queryFn: read }).subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(0);
  read.mockClear();
  return { read, stop };
}

it("turns a burst into a read now and one after the last event", async () => {
  const client = new QueryClient();
  const { read, stop } = await watch(client, "tournament");
  const other = await watch(client, "encounter");

  for (let event = 0; event < 40; event++) void readAfresh(client, ["tournament"]);
  void readAfresh(client, ["encounter"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(1);
  expect(other.read).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(other.read).toHaveBeenCalledTimes(1);

  void readAfresh(client, ["tournament"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(3);
  stop();
  other.stop();
});

it("drops a timer that fires after a newer read", async () => {
  const client = new QueryClient();
  const { read, stop } = await watch(client, "tournament");
  const now = vi.spyOn(performance, "now").mockReturnValue(0);

  void readAfresh(client, ["tournament"]);
  void readAfresh(client, ["tournament"]);
  // The timer is held back past its second, and the next event comes first.
  now.mockReturnValue(1_500);
  void readAfresh(client, ["tournament"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(read).toHaveBeenCalledTimes(2);
  // The newer window still stands: an event inside it waits for its end.
  void readAfresh(client, ["tournament"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  now.mockRestore();
  stop();
});
