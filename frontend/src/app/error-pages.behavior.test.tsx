// @vitest-environment happy-dom
//
// The error pages under Next's own boundary, not a stand-in: which of the functions it hands them asks the server again
// is Next's to decide, and "Try again" once called the one that does not.
import { act, use, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "next/dist/client/components/error-boundary";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";

import DraftError from "@/app/(site)/draft/error";
import SiteError from "@/app/(site)/error";
import AdminError from "@/app/admin/error";
import BalancerError from "@/app/balancer/error";
import GlobalError from "@/app/global-error";
import RecapError from "@/app/recap/[year]/error";

/** The route's own content: the first answer was a failure, `answer` is what the server says when asked again. */
function Segment({ answer }: Readonly<{ answer: Promise<ReactNode> | null }>) {
  if (!answer) throw new Error("The API is down");
  return use(answer);
}

function Route({ ErrorPage, next }: Readonly<{ ErrorPage: ComponentType; next: Promise<ReactNode> }>) {
  const [answer, setAnswer] = useState<Promise<ReactNode> | null>(null);
  const router = useMemo(() => ({ refresh: () => setAnswer(next) }), [next]);
  return (
    <AppRouterContext.Provider value={router}>
      <ErrorBoundary errorComponent={ErrorPage}>
        <Segment answer={answer} />
      </ErrorBoundary>
    </AppRouterContext.Provider>
  );
}

const open = (ErrorPage: ComponentType, next: Promise<ReactNode>) => {
  const container = document.body.appendChild(document.createElement("div"));
  act(() => createRoot(container, { onCaughtError: () => {} }).render(<Route ErrorPage={ErrorPage} next={next} />));
  return container;
};

const retry = (container: HTMLElement) => act(async () => container.querySelector("button")!.click());

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("an error page's retry", () => {
  it.each([
    ["the site", SiteError],
    ["the draft room", DraftError],
    ["the admin panel", AdminError],
    ["the balancer", BalancerError],
    ["the recap", RecapError],
    ["the last resort", GlobalError]
  ])("brings the page back once the server answers: %s", async (_, ErrorPage) => {
    const container = open(ErrorPage as ComponentType, Promise.resolve("The page"));
    expect(container.textContent).not.toBe("The page");

    await retry(container);
    expect(container.textContent).toBe("The page");
  });

  it("shows that it is trying until the server answers", async () => {
    const server = Promise.withResolvers<ReactNode>();
    const container = open(SiteError as ComponentType, server.promise);
    await retry(container);
    const button = container.querySelector("button");
    expect(button?.getAttribute("aria-busy")).toBe("true");
    expect(button?.disabled).toBe(true);

    await act(async () => server.resolve("The page"));
    expect(container.textContent).toBe("The page");
  });
});
