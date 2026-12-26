// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import type { ErrorDescription } from "@craazzzyyfoxx/admin-kit/provider";

import { ApiError, NetworkError } from "@/lib/api/error";
import { WordedError } from "@/lib/worded-error";

import { useAdminRefusals } from "./useAdminRefusals";
import { useErrorDescriber } from "./useErrorDescriber";

const messages = {
  adminErrors: { grid_in_use: "{count, plural, one {# tournament uses} other {# tournaments use}} this grid." },
  errors: { flow: { formation_not_forming: "Press Start forming first." } }
};

const refusal = (status: number, code: string, msg: string, method: string, values?: Record<string, number>) =>
  new ApiError(status, [{ code, msg, values }], undefined, { method, requestId: "9f1c" });

/** The describer lives in the root layout; the dictionary comes and goes with the admin's. */
async function describer(admin: boolean) {
  let describe!: (error: unknown) => ErrorDescription;
  const Root = ({ children }: { children?: ReactNode }) => {
    describe = useErrorDescriber();
    return children;
  };
  const Admin = () => {
    useAdminRefusals();
    return null;
  };
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <Root>{admin ? <Admin /> : null}</Root>
      </NextIntlClientProvider>
    )
  );
  return { describe, leave: () => act(async () => root.unmount()) };
}

it("says a known refusal in the reader's language, with its values", async () => {
  const { describe, leave } = await describer(true);
  expect(describe(refusal(409, "grid_in_use", "Cannot delete grid", "DELETE", { count: 3 }))).toMatchObject({
    message: "3 tournaments use this grid.",
    detail: ""
  });
  expect(describe(refusal(409, "formation_not_forming", "Formation node 12 is draft", "POST")).message).toBe(
    "Press Start forming first."
  );
  await leave();
});

it("says one sentence for several rows refused alike", async () => {
  const { describe, leave } = await describer(true);
  const rows = ["A", "B"].map((name) => ({ code: "formation_not_forming", msg: `Row ${name} is draft` }));
  expect(describe(new ApiError(409, rows, undefined, { method: "POST" })).message).toBe("Press Start forming first.");
  await leave();
});

it("the admin words an unknown refusal by its status and keeps the server's text for the details", async () => {
  const { describe, leave } = await describer(true);
  expect(describe(refusal(409, "conflict", "slug_taken_elsewhere", "PATCH"))).toEqual({
    status: 409,
    requestId: "9f1c",
    write: true,
    message: "",
    detail: "slug_taken_elsewhere"
  });
  await leave();
});

it("the public site shows a refused write as it came, never a failed read or the server's own failure", async () => {
  // Leaving the admin takes its dictionary along.
  await (await describer(true)).leave();
  const { describe, leave } = await describer(false);
  expect(describe(refusal(409, "grid_in_use", "That side was just claimed", "POST")).message).toBe(
    "That side was just claimed"
  );
  expect(describe(refusal(404, "not_found", "Tournament not found", "GET")).message).toBe("");
  expect(describe(new ApiError(404, [{ code: "not_found", msg: "Tournament not found" }])).message).toBe("");
  expect(describe(refusal(503, "unavailable", "service unavailable", "POST"))).toMatchObject({
    message: "",
    detail: "service unavailable"
  });
  await leave();
});

it("takes the text of our own check as the reason, never that of a bug", async () => {
  const { describe, leave } = await describer(true);
  expect(describe(new WordedError("Choose a tournament first"))).toEqual({ message: "Choose a tournament first" });
  expect(describe(new TypeError("x is undefined"))).toEqual({ detail: "x is undefined" });
  await leave();
});

it("a request without an answer is a lost connection, and worth checking only after a write", async () => {
  const { describe, leave } = await describer(false);
  expect(describe(new NetworkError("POST", new TypeError("Failed to fetch")))).toEqual({ kind: "network", write: true });
  expect(describe(new NetworkError("GET", new TypeError("Load failed")))).toEqual({ kind: "network", write: false });
  expect(describe(new NetworkError("POST", new Error("aborted"), true))).toEqual({ kind: "timeout", write: true });
  await leave();
});
