import { afterEach, expect, it, vi } from "vitest";

import { ApiError, NetworkError } from "@/lib/api/error";
import adminService from "@/services/admin.service";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/fetch", () => ({ apiFetch }));

const answer = (job: object) => apiFetch.mockResolvedValue({ json: async () => ({ id: 7, error: null, result_json: null, ...job }) });
const failure = () => adminService.generateBracket(3).catch((error: unknown) => error);

afterEach(() => vi.useRealTimers());

it("throws what a refused job kept, with its code and values", async () => {
  const fields = [{ count: 3, field: null, msg: "Has matches", code: "stage_has_matches" }];
  answer({ status: "failed", error: "Has matches", result_json: { fields } });
  const error = await failure();
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 422, details: [{ code: "stage_has_matches", values: { count: 3 } }] });
});

it("tells a crash from a refusal", async () => {
  answer({ status: "failed", error: "RuntimeError: boom" });
  expect(await failure()).toMatchObject({ status: 500, details: [{ msg: "RuntimeError: boom" }] });
});

it("says it stopped waiting, not that the job failed", async () => {
  vi.useFakeTimers();
  answer({ status: "running" });
  const stopped = failure();
  await vi.advanceTimersByTimeAsync(121_000);
  const error = await stopped;
  expect(error).toBeInstanceOf(NetworkError);
  expect(error).toMatchObject({ method: "POST", timedOut: true });
});
