import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/error";

import EncounterPage, { generateMetadata } from "./page";

const { getEncounter } = vi.hoisted(() => ({ getEncounter: vi.fn() }));

vi.mock("@/services/encounter.service", () => ({ default: { getEncounter } }));
vi.mock("@/services/pickBan.service", () => ({ default: { getPickBanState: async () => null } }));
vi.mock("@/services/captain.service", () => ({ default: { getReports: async () => null } }));
vi.mock("@/lib/datetime/server", () => ({ getFormatter: async () => ({}) }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));

const NOT_FOUND = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };

// In braces: vitest runs a function returned from `beforeEach` as cleanup, and `mockReset` returns the mock.
beforeEach(() => {
  getEncounter.mockReset();
});

// Either one throwing something else is the error card, so both have to answer the same.
describe.each([
  ["metadata", (id: string) => generateMetadata({ params: Promise.resolve({ id }) })],
  ["page", (id: string) => EncounterPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) })]
])("/encounters/[id] %s", (_, open) => {
  it.each(["Encounter not found", "Tournament not found"])("is the not-found page when the API says: %s", async (msg) => {
    getEncounter.mockRejectedValue(new ApiError(404, [{ msg, code: "not_found" }]));

    await expect(open("99999999")).rejects.toMatchObject(NOT_FOUND);
  });

  it("is the not-found page for an address that is no id, without asking the API", async () => {
    await expect(open("abc")).rejects.toMatchObject(NOT_FOUND);
    expect(getEncounter).not.toHaveBeenCalled();
  });

  it("stays an error when the API fails: an outage is not a missing match", async () => {
    const outage = new ApiError(503, [{ msg: "Service unavailable", code: "unavailable" }]);
    getEncounter.mockRejectedValue(outage);

    await expect(open("5")).rejects.toBe(outage);
  });
});
