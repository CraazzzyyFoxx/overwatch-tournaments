import { describe, expect, it } from "vitest";

import { fieldErrorsFrom, type Translate } from "@/lib/forms/form-errors";
import { parseApiError, storedRefusal } from "@/lib/api/error";

/**
 * The point of this file: a per-field rejection must survive the gateway's error
 * body with its `code` and `field` attached.
 *
 * A worker raises `ApiHTTPException([ApiExc(msg, code, field), …])`; the RPC
 * envelope carries the items under `error.details.fields` and the v1 gateway
 * spreads that next to `detail`/`code` (`gateway/internal/apierr.WriteError`).
 * `detail` is only the human texts joined into one string — parsing THAT was how
 * two field errors became one anonymous banner and `fieldErrorsFrom` had nothing
 * to attach to an input.
 */

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The exact 422 a registration PATCH with two bad answers produces. */
const REGISTRATION_422 = {
  code: "unprocessable",
  detail: "Invalid format.; Not one of the options.",
  fields: [
    { field: "identity_battlenet", msg: "Invalid format.", code: "invalid_format" },
    { field: "server", msg: "Not one of the options.", code: "invalid_option" },
  ],
};

describe("parseApiError", () => {
  it("keeps each field rejection's own code and field", async () => {
    const error = await parseApiError(response(422, REGISTRATION_422), "POST");

    expect(error.status).toBe(422);
    expect(error.details).toEqual([
      { msg: "Invalid format.", code: "invalid_format", field: "identity_battlenet" },
      { msg: "Not one of the options.", code: "invalid_option", field: "server" },
    ]);
  });

  it("reaches the form as two field messages, not one banner", async () => {
    const t: Translate = Object.assign((key: string) => `ru:${key}`, {
      has: () => true,
    }) as Translate;

    const result = fieldErrorsFrom(await parseApiError(response(422, REGISTRATION_422), "POST"), t);

    expect(result.fields).toEqual({
      identity_battlenet: "ru:invalid_format",
      server: "ru:invalid_option",
    });
    expect(result.form).toBeNull();
  });

  it("reads a whole-request rejection that names a request key", async () => {
    const error = await parseApiError(
      response(409, {
        code: "conflict",
        detail: "The registration form changed; reload and try again.",
        fields: [
          {
            field: "form_version_id",
            msg: "The registration form changed; reload and try again.",
            code: "form_version_stale",
          },
        ],
      }),
      "POST"
    );

    expect(error.details).toEqual([
      {
        msg: "The registration form changed; reload and try again.",
        code: "form_version_stale",
        field: "form_version_id",
      },
    ]);
  });

  it("reads the v2 body, where the entries sit under error.details", async () => {
    const error = await parseApiError(
      response(422, {
        ok: false,
        error: {
          code: "unprocessable",
          message: "Invalid format.",
          details: {
            fields: [{ field: "identity_battlenet", msg: "Invalid format.", code: "invalid_format" }],
          },
        },
      }),
      "POST"
    );

    expect(error.details).toEqual([
      { msg: "Invalid format.", code: "invalid_format", field: "identity_battlenet" },
    ]);
  });

  it("keeps the values of a refusal and the request it answers", async () => {
    const answer = new Response(
      JSON.stringify({
        code: "conflict",
        detail: "Cannot delete grid: 3 tournament(s) use its versions",
        fields: [
          { field: null, msg: "Cannot delete grid: 3 tournament(s) use its versions", code: "grid_in_use", count: 3 }
        ]
      }),
      { status: 409, headers: { "Content-Type": "application/json", "X-Request-ID": "9f1c27ab" } }
    );
    const error = await parseApiError(answer, "DELETE");

    expect(error.details[0]).toMatchObject({ code: "grid_in_use", values: { count: 3 } });
    expect(error).toMatchObject({ requestId: "9f1c27ab", method: "DELETE" });
  });

  it("falls back to detail when nothing structured came with it", async () => {
    const error = await parseApiError(response(404, { detail: "Tournament not found", code: "not_found" }), "POST");

    expect(error.details).toEqual([{ msg: "Tournament not found", code: "not_found" }]);
  });

  it("ignores a `fields` key that is not a list of error items", async () => {
    // `fields` is also an ordinary query/response key; entries without a `msg`
    // are not rejections and must not replace the real message.
    const error = await parseApiError(
      response(400, { detail: "bad request", code: "bad_request", fields: ["name", "size"] }),
      "POST"
    );

    expect(error.details).toEqual([{ msg: "bad request", code: "bad_request" }]);
  });

  it("drops pydantic's error type from a validator's message", async () => {
    const fields = [{ field: "link", msg: "Value error, must be an https link", code: "value_error" }];
    const error = await parseApiError(response(422, { detail: "Value error, must be an https link", fields }), "POST");

    expect(error.details).toMatchObject([{ msg: "must be an https link", code: "value_error", field: "link" }]);
  });

  it("still expands a pydantic detail array", async () => {
    const error = await parseApiError(
      response(422, { detail: [{ msg: [{ loc: ["body", "name"], msg: "Field required" }], code: "invalid" }] }),
      "POST"
    );

    expect(error.details).toEqual([{ msg: "name: Field required", code: "invalid", field: "name" }]);
  });
});

it("reads a refusal a job kept like the answer to a request", () => {
  const kept = storedRefusal({
    detail: "Group A needs 2 teams",
    fields: [{ msg: "Group A needs 2 teams", code: "group_not_enough_teams", field: null, group: "A" }]
  });
  expect(kept.details[0]).toMatchObject({ code: "group_not_enough_teams", values: { group: "A" } });
  expect(kept).toMatchObject({ status: 422, method: "POST" });
  // A row written before refusals had codes.
  expect(storedRefusal({ detail: "RuntimeError: boom" }, 500).details).toEqual([{ msg: "RuntimeError: boom", code: "error" }]);
});
