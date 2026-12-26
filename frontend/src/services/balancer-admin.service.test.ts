import { expect, it, vi } from "vitest";

import balancerAdminService from "@/services/balancer-admin.service";
import type { AdminGoogleSheetFeedUpsertInput } from "@/types/balancer-admin.types";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/fetch", () => ({ apiFetch }));

it("finds the mapping issues where the gateway relays them", async () => {
  const errors = [{ code: "unknown_column", target: "identity_battlenet", column: "Tag", message: "No such column" }];
  const refusal = { field: null, msg: "error", code: "sheet_mapping_invalid", message: "Invalid mapping", errors };
  apiFetch.mockResolvedValue(Response.json({ detail: "error", code: "unprocessable", fields: [refusal] }, { status: 422 }));

  const result = await balancerAdminService.upsertTournamentSheetWithValidation(1, {} as AdminGoogleSheetFeedUpsertInput);

  expect(result).toMatchObject({ ok: false, error: { errors } });
});
