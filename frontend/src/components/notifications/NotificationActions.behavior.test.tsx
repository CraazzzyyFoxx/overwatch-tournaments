// @vitest-environment happy-dom
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
import { WordedError } from "@/lib/worded-error";
import type { NotificationItem } from "@/types/notification.types";

import { NotificationActions } from "./NotificationActions";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const accept = vi.hoisted(() => vi.fn());
const requestPlayerMerge = vi.hoisted(() => vi.fn());
vi.mock("@/services/auth.service", () => ({ authService: { requestPlayerMerge } }));
vi.mock("@/services/registration-team.service", () => ({ default: { accept } }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { apiError: vi.fn() } }));

it("says a refused answer even when the bell was closed before it came", async () => {
  const answer = Promise.withResolvers<never>();
  accept.mockReturnValue(answer.promise);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QueryClientProvider client={new QueryClient()}>
          <NotificationActions
            item={{ kind: "team_invite.received", payload: { invite_id: 7 } } as unknown as NotificationItem}
            done={null}
            onResolved={vi.fn()}
          />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
  await act(async () => container.querySelector("button")!.click());
  await act(async () => root.unmount());
  await act(async () => answer.reject(new ApiError(409, [{ code: "invite_expired", msg: "This invite has expired" }])));

  expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(
    new WordedError(en.registrationTeams.errors.invite_expired),
    { title: en.registrationTeams.offers.acceptFailed, row: 7 }
  );
});

it.each([
  ["profile.duplicate", true, "mergeNeedsConfirmation", undefined],
  ["profile.duplicate", false, "mergeRequested", undefined],
  ["profile.merge_confirm", false, "mergeRequested", 31]
])("%s: a yes (needs_confirmation=%s) says %s, a failure keeps the question, a no asks nobody", async (
  kind,
  needs_confirmation,
  outcome,
  question
) => {
  requestPlayerMerge.mockReset();
  const onResolved = vi.fn();
  const failed = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QueryClientProvider
          client={
            new QueryClient({
              mutationCache: new MutationCache({ onError: (_error, _variables, _result, { meta }) => failed(meta?.errorTitle) })
            })
          }
        >
          <NotificationActions
            item={{ id: 31, kind, payload: { player_id: 9 } } as unknown as NotificationItem}
            done={null}
            onResolved={onResolved}
          />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
  const press = (label: string) =>
    act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent === label)!.click());
  const { mergeYes, mergeNo, mergeFailed } = en.notifications.actions;

  requestPlayerMerge.mockRejectedValueOnce(new ApiError(404, [{ code: "not_found", msg: "Player not found" }]));
  await press(mergeYes);
  // The shared mutation toast says it, under this title.
  expect(failed).toHaveBeenCalledExactlyOnceWith(mergeFailed);
  expect(onResolved).not.toHaveBeenCalled();

  requestPlayerMerge.mockResolvedValueOnce({ needs_confirmation });
  await press(mergeYes);
  expect(requestPlayerMerge.mock.calls).toEqual([
    [9, question],
    [9, question]
  ]);
  expect(onResolved).toHaveBeenLastCalledWith(outcome);

  await press(mergeNo);
  expect(onResolved).toHaveBeenLastCalledWith("mergeDeclined");
  expect(requestPlayerMerge).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});
