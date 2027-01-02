import { apiFetch } from "@/lib/api/fetch";
import type { Schema } from "@/types/api";
import type { CaptainReport, CaptainReportsResponse } from "@/types/encounter.types";
/** The finished series as one captain saw it; `basis_version` is the `encounter.result_version` the form was filled against. */
type CaptainReportInput = Pick<
  Required<Schema<"tournament.TeamReportIn">>,
  "basis_version" | "games_played" | "results" | "closeness" | "map_codes"
> &
  Schema<"tournament.TeamReportIn">;

export interface CaptainReportSubmitResult {
  id: number;
  result_status: string;
  status: string;
  result_source: string | null;
  result_version: number;
  /** The standing, one line per live participation. */
  teams: { encounter_team_id: number; score: number; placement: number | null }[];
  closeness: number | null;
  reports: CaptainReport[];
}

class CaptainService {
  async submitReport(
    encounterId: number,
    data: CaptainReportInput
  ): Promise<CaptainReportSubmitResult> {
    const response = await apiFetch(`/api/v1/encounters/${encounterId}/report`, {
      method: "POST",
      body: data,
    });
    return response.json();
  }

  /**
   * Returns the reports *and* the tournament's report-form config: the config
   * rides this envelope so the dialog needs no second round trip and can never
   * render rules that disagree with the reports shown beside them.
   */
  async getReports(encounterId: number): Promise<CaptainReportsResponse> {
    const response = await apiFetch(`/api/v1/encounters/${encounterId}/reports`);
    return response.json();
  }

  /** The caller's seat in the encounter; both null when they captain none of its participations. */
  async getMyRole(
    encounterId: number
  ): Promise<{ encounter_team_id: number | null; slot: number | null }> {
    const response = await apiFetch(`/api/v1/encounters/${encounterId}/my-role`);
    return response.json();
  }
}

const captainService = new CaptainService();
export default captainService;
