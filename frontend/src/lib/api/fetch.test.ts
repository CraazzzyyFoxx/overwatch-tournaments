import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

vi.mock("./routes", () => ({ internalApiOrigin: () => "http://gateway" }));
vi.mock("@/lib/auth/tokens", () => ({ getAccessTokenCookie: async () => "secret-token" }));

import { NetworkError } from "./error";
import { apiFetch } from "./fetch";

const fetchMock = vi.fn<typeof fetch>();
let logged: MockInstance<typeof console.error>;

const answer = (status: number, detail: unknown) => Response.json({ detail }, { status });
const lines = () => logged.mock.calls.map((call) => call.join(" "));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock.mockReset());
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  logged.mockRestore();
});

describe("a failed server read", () => {
  it("leaves one line with the request, the status and the server's message, and still throws", async () => {
    fetchMock.mockResolvedValue(answer(422, [{ msg: "per_page: too large\nsort: unknown", code: "invalid" }]));

    await expect(apiFetch("/api/v1/users", { query: { workspace_id: "all", per_page: 5000 } })).rejects.toMatchObject({
      status: 422
    });

    expect(lines()).toEqual([
      "[apiFetch] GET /api/v1/users?workspace_id=all&per_page=5000 failed: 422 per_page: too large sort: unknown"
    ]);
  });

  it("names the network's reason, and the timeout", async () => {
    const refused = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    fetchMock.mockRejectedValueOnce(refused);
    const failure = await apiFetch("/api/v1/tournaments", { skipWorkspace: true }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NetworkError);
    expect(failure).toMatchObject({ method: "GET", message: "fetch failed", cause: { code: "ECONNREFUSED" } });

    fetchMock.mockImplementationOnce((_url, init) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
      return promise;
    });
    // With a signal of the caller's that never fires, like the one React Query hands to a prefetch.
    const { signal } = new AbortController();
    await expect(apiFetch("/api/v1/tournaments", { skipWorkspace: true, timeout: 5, signal })).rejects.toMatchObject({
      name: "TypeError",
      method: "GET",
      timedOut: true
    });

    expect(lines()).toEqual([
      "[apiFetch] GET /api/v1/tournaments failed: fetch failed: ECONNREFUSED",
      "[apiFetch] GET /api/v1/tournaments failed: no answer in 5 ms"
    ]);
  });

  it("a request its caller called off is not a lost connection", async () => {
    const caller = new AbortController();
    fetchMock.mockImplementationOnce((_url, init) => {
      caller.abort();
      return Promise.reject(init!.signal!.reason);
    });
    await expect(
      apiFetch("/api/v1/tournaments", { skipWorkspace: true, timeout: 5000, signal: caller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("keeps credentials out of the line, those in the path too", async () => {
    fetchMock.mockImplementation(async () => answer(500, "boom"));
    await expect(apiFetch("/api/v1/scrims/room-key/claim", { skipWorkspace: true, method: "POST" })).rejects.toThrow();
    await expect(apiFetch("/api/v1/recap/cards/card-key")).rejects.toThrow();

    expect(lines()).toEqual([
      "[apiFetch] POST /api/v1/scrims/***/claim failed: 500 boom",
      "[apiFetch] GET /api/v1/recap/cards/*** failed: 500 boom"
    ]);
  });

  it.each([
    [401, "Unauthorized"],
    [403, "Forbidden"],
    [404, "Not found"],
    // How some lookups say 404 (`isNotFoundError`).
    [400, [{ msg: "No such user", code: "not_found" }]]
  ])("stays silent about %i, a normal answer", async (status, detail) => {
    fetchMock.mockResolvedValue(answer(status, detail));
    await expect(apiFetch("/api/v1/users/ana", { skipWorkspace: true })).rejects.toMatchObject({ status });
    expect(lines()).toEqual([]);
  });

  it("stays silent when the caller aborts or handles the status itself", async () => {
    const abort = new AbortController();
    abort.abort();
    fetchMock.mockRejectedValueOnce(abort.signal.reason);
    await expect(apiFetch("/api/v1/users", { skipWorkspace: true, signal: abort.signal })).rejects.toThrow();

    fetchMock.mockResolvedValue(answer(500, "boom"));
    expect((await apiFetch("/api/v1/users", { skipWorkspace: true, throwOnError: false })).status).toBe(500);

    expect(lines()).toEqual([]);
  });
});
