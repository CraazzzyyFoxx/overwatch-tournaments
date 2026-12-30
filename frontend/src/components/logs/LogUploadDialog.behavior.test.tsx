// @vitest-environment happy-dom
import { act, createRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { DescribedErrors } from "@/test/described-errors";
import type { LogUploadResponse } from "@/types/admin.types";
import { LogUploadDialog, type LogUploadHandle } from "./LogUploadDialog";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const upload = vi.fn();
vi.mock("@/services/admin.service", () => ({ default: { uploadMatchLogs: (...args: unknown[]) => upload(...args) } }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/stores/auth-profile.store", () => {
  const state = { user: { id: 1 } };
  return { useAuthProfileStore: Object.assign((pick: (value: typeof state) => unknown) => pick(state), { getState: () => state }) };
});
vi.mock("@/lib/logs/use-log-directory", () => ({
  useLogDirectory: () => ({ accountId: 1, handle: null, autoUpload: false, isLoading: false, error: null })
}));
vi.mock("@/lib/datetime/client", () => ({ useFormatter: () => ({ relativeTime: () => "now", number: String }) }));

const root = { current: null as ReturnType<typeof createRoot> | null };

beforeEach(() => {
  upload.mockReset();
  vi.mocked(notify.success).mockClear();
  vi.mocked(notify.warning).mockClear();
});
afterEach(() => act(async () => root.current?.unmount()));

/** Picks the two files by hand and uploads them; returns what the warning says, if there is one. */
async function send(reply: LogUploadResponse) {
  upload.mockResolvedValue(reply);
  const handle = createRef<LogUploadHandle>();
  root.current = createRoot(document.createElement("div"));
  await act(async () =>
    root.current!.render(
      <QueryClientProvider client={new QueryClient()}>
        <DescribedErrors>
          <LogUploadDialog ref={handle} scope={{ tournamentId: 42 }} />
        </DescribedErrors>
      </QueryClientProvider>
    )
  );
  await act(async () => handle.current!.open());
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { value: [new File(["a"], "a.log"), new File(["b"], "b.log")] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  const submit = [...document.querySelectorAll("button")].find((button) => button.textContent === "Upload 2 files")!;
  await act(async () => submit.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const item = (id: number, filename: string, missing_events?: string[]) => ({
  record_id: id, filename, attached_encounter_id: null, missing_events
});

it("names each taken log that lacks something, and still closes", async () => {
  await send({ uploaded: [item(1, "a.log", ["kills"]), item(2, "b.log", [])], errors: [] });

  expect(notify.success).not.toHaveBeenCalled();
  const [title, options] = vi.mocked(notify.warning).mock.calls[0];
  expect(title).toBe("Logs queued");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const said = renderToStaticMarkup(options!.description);
  expect(said).toContain("a.log: The log has no kills: switch them on in the lobby settings");
  expect(said).not.toContain("b.log");
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

it("says so even when another file of the upload was refused", async () => {
  await send({
    uploaded: [item(1, "a.log", ["ultimates"])],
    errors: [{ filename: "b.log", error: "not finished", status: 400 }]
  });

  expect(notify.warning).toHaveBeenCalledOnce();
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  // Only the refused file is left to send again.
  expect([...document.querySelectorAll("button")].map((button) => button.textContent)).toContain("Upload 1 file");
});

it("only confirms complete logs, an older worker's reply included", async () => {
  await send({ uploaded: [item(1, "a.log", []), item(2, "b.log")], errors: [] });

  expect(notify.warning).not.toHaveBeenCalled();
  expect(notify.success).toHaveBeenCalledOnce();
});
