// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";

import en from "@/i18n/messages/en.json";
import { ApiError, NetworkError } from "@/lib/api/error";
import { WordedError } from "@/lib/worded-error";
import { DescribedErrors } from "@/test/described-errors";

import { useTeamFailureText, useTeamFailureToast, type TeamFailureToast } from "./useTeamFailure";

vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { apiError: vi.fn() } }));

const TEXTS = en.registrationTeams.errors;
const refusal = (code: string, status = 409) =>
  new ApiError(status, [{ code, msg: "English server text" }], undefined, { method: "POST" });

let text: (error: unknown) => string;
let failure: TeamFailureToast;
function Probe() {
  const nextText = useTeamFailureText();
  const nextFailure = useTeamFailureToast();
  useEffect(() => {
    text = nextText;
    failure = nextFailure;
  });
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <DescribedErrors>
        <Probe />
      </DescribedErrors>
    )
  );
});

it("words a refusal from the team table, a new code included, and never in the server's English", () => {
  expect(text(refusal("slot_taken"))).toBe(TEXTS.slot_taken);
  expect(text(refusal("brand_new_code"))).toBe(TEXTS.request_failed);
  // Refused before anything was written, though the status is that of an outage.
  expect(text(refusal("rate_limit_unavailable", 503))).toBe(TEXTS.rate_limit_unavailable);

  failure("Could not leave the team").onError(refusal("slot_taken"));
  expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(new WordedError(TEXTS.slot_taken), {
    title: "Could not leave the team"
  });
});

it("the toast and the meta name one title and one row, for a success on that row to take the toast away", () => {
  const { meta, onError } = failure("Could not decline", (invite: { id: number }) => invite.id);
  onError(refusal("slot_taken"), { id: 7 });
  expect(meta.errorTitle).toBe("Could not decline");
  expect(meta.errorRow({ id: 7 })).toBe(7);
  expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(expect.any(WordedError), {
    title: "Could not decline",
    row: 7
  });
});

it("an ended session goes to the toast that offers to sign in", () => {
  const ended = refusal("unauthorized", 401);
  failure("Could not leave the team").onError(ended);
  expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(ended, { title: "Could not leave the team" });
});

it("a lost connection says that the team may have been created, not just to try again", () => {
  const lost = new NetworkError("POST", new TypeError("Failed to fetch"));
  expect(text(lost)).toBe(
    "No connection to the server. Check your internet. The change may have gone through. Refresh the data and check before trying again."
  );

  failure("Could not leave the team").onError(lost);
  expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(lost, { title: "Could not leave the team" });
});
