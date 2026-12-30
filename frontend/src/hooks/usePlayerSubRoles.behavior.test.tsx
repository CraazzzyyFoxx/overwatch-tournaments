// @vitest-environment happy-dom
//
// The label decorates screens that must work without it: a failed read leaves an empty map and says nothing.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { SubRolesByRole } from "@/types/user.types";

import { usePlayerSubRoles } from "./usePlayerSubRoles";
import { useSubRoleLabel } from "./useSubRoleLabel";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getSubRoles = vi.hoisted(() => vi.fn());
vi.mock("@/services/user.service", () => ({ default: { getSubRoles } }));

const seen: { result?: ReadonlyMap<number, SubRolesByRole> } = {};
function Probe({ userIds }: Readonly<{ userIds: readonly number[] }>) {
  const result = usePlayerSubRoles(userIds, "overwatch");
  useEffect(() => {
    seen.result = result;
  });
  return null;
}

let root: Root | undefined;
async function read(userIds: readonly number[]) {
  // The app's own default would retry: the hook has to turn that off itself.
  const client = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <Probe userIds={userIds} />
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  return client;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  seen.result = undefined;
  getSubRoles.mockReset();
});

describe("usePlayerSubRoles", () => {
  it("asks once for the sorted unique ids and maps the answer by player", async () => {
    getSubRoles.mockResolvedValue({ users: [{ user_id: 2, sub_roles: { damage: "hitscan" } }] });
    await read([2, 1, 2]);
    expect(getSubRoles.mock.calls).toEqual([[[1, 2], "overwatch"]]);
    expect(seen.result).toEqual(new Map([[2, { damage: "hitscan" }]]));
  });

  it("splits more than 200 players into two requests and merges them", async () => {
    getSubRoles.mockImplementation(async (ids: number[]) => ({
      users: ids.map((user_id) => ({ user_id, sub_roles: { support: "main_heal" } }))
    }));
    await read(Array.from({ length: 201 }, (_, index) => index + 1));
    expect(getSubRoles.mock.calls.map(([ids]) => ids.length)).toEqual([200, 1]);
    expect(seen.result?.size).toBe(201);
  });

  it("asks nothing for an empty list", async () => {
    await read([]);
    expect(getSubRoles).not.toHaveBeenCalled();
    expect(seen.result?.size).toBe(0);
  });

  it("is an empty map after a failed read, with one attempt and no toast", async () => {
    getSubRoles.mockRejectedValue(new Error("no such route"));
    const client = await read([1]);
    expect(getSubRoles).toHaveBeenCalledTimes(1);
    expect(seen.result?.size).toBe(0);
    const [query] = client.getQueryCache().getAll();
    expect(query.state.status).toBe("error");
    expect(query.meta?.suppressErrorToast).toBe(true);
  });
});

function Label({ slug }: Readonly<{ slug: string | null }>) {
  return JSON.stringify(useSubRoleLabel()(slug));
}

describe("useSubRoleLabel", () => {
  it.each([
    ["main_heal", "Main Heal", "Основной хил"],
    ["flex", "Flex", "Flex"],
    [null, null, null]
  ])("names %s", (slug, inEnglish, inRussian) => {
    const label = (locale: "en" | "ru") => {
      const html = renderToStaticMarkup(
        <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : ru}>
          <Label slug={slug} />
        </NextIntlClientProvider>
      );
      return JSON.parse(html.replaceAll("&quot;", '"')) as string | null;
    };
    expect(label("en")).toBe(inEnglish);
    expect(label("ru")).toBe(inRussian);
  });
});
