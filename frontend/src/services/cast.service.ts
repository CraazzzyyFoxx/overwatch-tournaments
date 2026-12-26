import { apiFetch } from "@/lib/api/fetch";
import { completeDocument, storedDocument } from "@/lib/cast/template";
import type {
  CastAsset,
  CastControl,
  CastObsReport,
  CastState,
  CastStyle,
  CastStyleDocument,
  CastStyleSummary,
  CastTournamentStyle,
  CastTournamentStyleWrite,
  CastUpdate,
  StoredCastStyleDocument
} from "@/types/cast.types";

const base = (workspaceId: number) => `/api/v1/streams/cast/${workspaceId}`;

type StoredCastStyle = Omit<CastStyle, "document"> & { document: StoredCastStyleDocument };

/** A style with the scenes it leaves to its theme; `null` stays `null`. */
async function readStyle<T extends CastStyle | null = CastStyle>(response: Response): Promise<T> {
  const style = (await response.json()) as StoredCastStyle | null;
  return (style && { ...style, document: completeDocument(style.document) }) as T;
}

/** A community's broadcast (`rpc.stream.cast_*`). The path names the workspace, so no call injects one. */
const castService = {
  /** What the scenes show. Public: a scene page in OBS has no session to rely on. */
  async getState(workspaceId: number): Promise<CastState> {
    return apiFetch(base(workspaceId), { skipWorkspace: true }).then((response) => response.json());
  },

  /**
   * The style the scenes render now, or the one a tournament renders; `null` is
   * the platform's template. Public. 404 for a hidden or foreign tournament.
   */
  async getCurrentStyle(workspaceId: number, tournamentId?: number): Promise<CastStyle | null> {
    return apiFetch(`${base(workspaceId)}/style`, {
      query: { tournament_id: tournamentId },
      skipWorkspace: true
    }).then(readStyle<CastStyle | null>);
  },

  /** A scene page tells the panel what it sees in its OBS. Public. */
  async reportObs(workspaceId: number, report: CastObsReport): Promise<void> {
    await apiFetch(`${base(workspaceId)}/obs`, { method: "POST", body: report, skipWorkspace: true });
  },

  // ── the caster's panel: `cast.control` ──────────────────────────────────

  async getControl(workspaceId: number): Promise<CastControl> {
    return apiFetch(`${base(workspaceId)}/control`, { skipWorkspace: true }).then((response) => response.json());
  },

  async update(workspaceId: number, update: CastUpdate): Promise<CastState> {
    return apiFetch(`${base(workspaceId)}/control`, {
      method: "PATCH",
      body: update,
      skipWorkspace: true
    }).then((response) => response.json());
  },

  // ── styles and their files: `cast.style` ────────────────────────────────

  async listStyles(workspaceId: number): Promise<CastStyleSummary[]> {
    return apiFetch(`${base(workspaceId)}/styles`, { skipWorkspace: true }).then((response) => response.json());
  },

  async getStyle(workspaceId: number, styleId: number): Promise<CastStyle> {
    return apiFetch(`${base(workspaceId)}/styles/${styleId}`, { skipWorkspace: true }).then(readStyle);
  },

  async createStyle(
    workspaceId: number,
    style: { name: string; document: CastStyleDocument }
  ): Promise<CastStyle> {
    return apiFetch(`${base(workspaceId)}/styles`, {
      method: "POST",
      body: { ...style, document: storedDocument(style.document) },
      skipWorkspace: true
    }).then(readStyle);
  },

  /** `revision` is the one the edit started from; 409 when the stored style is newer. */
  async updateStyle(
    workspaceId: number,
    styleId: number,
    { document, ...update }: { revision: number; name?: string; document?: CastStyleDocument }
  ): Promise<CastStyle> {
    return apiFetch(`${base(workspaceId)}/styles/${styleId}`, {
      method: "PUT",
      body: document ? { ...update, document: storedDocument(document) } : update,
      skipWorkspace: true
    }).then(readStyle);
  },

  async deleteStyle(workspaceId: number, styleId: number): Promise<void> {
    await apiFetch(`${base(workspaceId)}/styles/${styleId}`, { method: "DELETE", skipWorkspace: true });
  },

  async listAssets(workspaceId: number): Promise<CastAsset[]> {
    return apiFetch(`${base(workspaceId)}/assets`, { skipWorkspace: true }).then((response) => response.json());
  },

  async uploadAsset(workspaceId: number, file: File): Promise<CastAsset> {
    const body = new FormData();
    body.append("file", file);
    return apiFetch(`${base(workspaceId)}/assets`, { method: "POST", body, skipWorkspace: true }).then(
      (response) => response.json()
    );
  },

  /** 409 while a style still uses the file. */
  async deleteAsset(workspaceId: number, assetId: number): Promise<void> {
    await apiFetch(`${base(workspaceId)}/assets/${assetId}`, { method: "DELETE", skipWorkspace: true });
  },

  async getTournamentStyle(workspaceId: number, tournamentId: number): Promise<CastTournamentStyle> {
    return apiFetch(`${base(workspaceId)}/tournaments/${tournamentId}/style`, { skipWorkspace: true }).then(
      (response) => response.json()
    );
  },

  async setTournamentStyle(
    workspaceId: number,
    tournamentId: number,
    choice: CastTournamentStyleWrite
  ): Promise<CastTournamentStyle> {
    return apiFetch(`${base(workspaceId)}/tournaments/${tournamentId}/style`, {
      method: "PUT",
      body: choice,
      skipWorkspace: true
    }).then((response) => response.json());
  }
};

export default castService;
