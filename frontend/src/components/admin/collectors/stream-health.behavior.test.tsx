// @vitest-environment happy-dom
//
// The polling switch offers "Retry" when its answer is lost. The first request may have gone through, so the retry must
// ask for the same state again, not for the opposite of what the panel has learned since.
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mutationFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { NetworkError } from "@/lib/api/error";
import type { StreamPollHealth } from "@/types/admin.types";

import { StreamHealthDashboard } from "./stream-health";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const service = vi.hoisted(() => ({
  getStreamPollHealth: vi.fn(),
  getSetting: vi.fn(),
  updateSetting: vi.fn()
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  apiError: vi.fn(),
  dismissFailures: vi.fn()
}));
vi.mock("@/services/admin.service", () => ({ default: service }));
vi.mock("@/hooks/useAuthProfile", () => ({ useAuthProfile: () => ({ user: { isSuperuser: true } }) }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: toast, showFailure: vi.fn() }));

const t = en.collectors.streams;
const health = (enabled: boolean) => ({ enabled, interval_seconds: 60, batch_size: 100 }) as StreamPollHealth;

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;

async function settle() {
  for (let turn = 0; turn < 5; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

beforeEach(async () => {
  vi.clearAllMocks();
  service.getStreamPollHealth.mockResolvedValue(health(true));
  service.getSetting.mockResolvedValue({ value: { enabled: true, batch_size: 100 } });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    mutationCache: new MutationCache(mutationFailures)
  });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
        <QueryClientProvider client={client}>
          <StreamHealthDashboard />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
  await settle();
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
});

it("retries the pause it was asked for, even when the panel already shows the polling paused", async () => {
  service.updateSetting.mockRejectedValueOnce(new NetworkError("PUT", new TypeError("offline")));
  const pause = [...container.querySelectorAll("button")].find((button) => button.textContent === t.pausePolling)!;
  await act(async () => pause.click());
  await settle();

  expect(toast.apiError).toHaveBeenCalledOnce();
  const [, { title, retry }] = toast.apiError.mock.lastCall!;
  expect(title).toBe(t.pollingToggleError);

  await act(async () => client.setQueryData(adminQueryKeys.streamsHealth(), health(false)));
  service.updateSetting.mockResolvedValue({});
  await act(async () => retry());
  await settle();

  expect(service.updateSetting.mock.calls.map(([, body]) => body.value.enabled)).toEqual([false, false]);
  expect(toast.success).toHaveBeenCalledWith(t.pollingPaused);
});
