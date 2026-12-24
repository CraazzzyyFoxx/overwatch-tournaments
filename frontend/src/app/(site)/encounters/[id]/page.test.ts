import { beforeEach, describe, expect, it, vi } from "vitest";

import { MissingPage } from "@/components/site/MissingPage";
import { ApiError } from "@/lib/api/error";

import EncounterPage, { generateMetadata } from "./page";

const { getEncounter } = vi.hoisted(() => ({ getEncounter: vi.fn() }));

vi.mock("@/services/encounter.service", () => ({ default: { getEncounter } }));
// Never answers: a missing match does not wait for the optional pre-game reads.
vi.mock("@/services/pickBan.service", () => ({ default: { getPickBanState: () => Promise.withResolvers().promise } }));
vi.mock("@/services/captain.service", () => ({ default: { getReports: async () => null } }));
vi.mock("@/lib/datetime/server", () => ({ getFormatter: async () => ({}) }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));

const metadata = (id: string) => generateMetadata({ params: Promise.resolve({ id }) });
const page = (id: string) =>
  EncounterPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });

beforeEach(() => {
  getEncounter.mockReset();
});

// The metadata must not throw either: its error would replace the page with the error card.
describe("/encounters/[id]", () => {
  it.each(["Encounter not found", "Tournament not found"])("is the missing page when the API says: %s", async (msg) => {
    getEncounter.mockRejectedValue(new ApiError(404, [{ msg, code: "not_found" }]));

    expect((await page("99999999")).type).toBe(MissingPage);
    expect(await metadata("99999999")).toEqual({});
  });

  it("is the missing page for an address that is no id, without asking the API", async () => {
    expect((await page("abc")).type).toBe(MissingPage);
    expect(await metadata("abc")).toEqual({});
    expect(getEncounter).not.toHaveBeenCalled();
  });

  it("stays an error when the API fails: an outage is not a missing match", async () => {
    const outage = new ApiError(503, [{ msg: "Service unavailable", code: "unavailable" }]);
    getEncounter.mockRejectedValue(outage);

    await expect(page("5")).rejects.toBe(outage);
    await expect(metadata("5")).rejects.toBe(outage);
  });
});
