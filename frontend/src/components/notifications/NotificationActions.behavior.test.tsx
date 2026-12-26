// @vitest-environment happy-dom
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
