// @vitest-environment happy-dom
import { act, use, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ACCESS_TOKEN_COOKIE } from "@/lib/auth/cookie-names";
import { resetRefreshStateForTests } from "@/lib/auth/tokens";
import { useAuthProfileStore } from "@/stores/auth-profile.store";

import { SignInRenewal } from "./SignInRenewal";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const renew = vi.fn();
const renewal = <SignInRenewal skeleton="Loading">No such page</SignInRenewal>;

/** Next's router as far as this goes: `refresh` puts the server's next answer in the route's place, as a transition. */
function Route({ answer }: Readonly<{ answer: Promise<ReactNode> }>) {
  const [refreshed, setRefreshed] = useState(false);
  useEffect(() => {
    router.refresh.mockImplementation(() => setRefreshed(true));
  }, []);
  return refreshed ? use(answer) : renewal;
}

const storeToken = () => {
  document.cookie = `${ACCESS_TOKEN_COOKIE}=fresh; path=/`;
};

/** Lets the token read, the refresh and what follows them finish. */
const settle = () => act(() => vi.dynamicImportSettled());

type SignInStatus = ReturnType<typeof useAuthProfileStore.getState>["status"];
const signIn = async (status: SignInStatus) => {
  act(() => useAuthProfileStore.setState({ status }));
  await settle();
};

const open = async (answer: Promise<ReactNode>) => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<Route answer={answer} />));
  await settle();
  return { container, root };
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "";
  document.cookie = `${ACCESS_TOKEN_COOKIE}=; path=/; max-age=0`;
  resetRefreshStateForTests();
  // A tab that slept past its token: nobody else is renewing it.
  useAuthProfileStore.setState({ status: "authenticated" });
  router.refresh.mockReset();
  // `/auth/refresh` as the browser meets it: a good answer also puts the new token in the cookie jar.
  renew.mockReset().mockImplementation(async () => {
    storeToken();
    return Response.json({ access_token: "fresh" });
  });
  vi.stubGlobal("fetch", renew);
});

describe("SignInRenewal", () => {
  it("keeps the page's skeleton until the server's answer to the visitor replaces it", async () => {
    const server = Promise.withResolvers<ReactNode>();
    const { container } = await open(server.promise);

    expect(renew).toHaveBeenCalledTimes(1);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("Loading");

    await act(async () => server.resolve("The match"));
    expect(container.textContent).toBe("The match");
  });

  it("waits for the sign-in a page load is renewing already, and renews nothing twice", async () => {
    useAuthProfileStore.setState({ status: "loading" });
    const { container } = await open(Promise.resolve("The match"));
    expect(container.textContent).toBe("Loading");
    expect(router.refresh).not.toHaveBeenCalled();

    storeToken();
    await signIn("authenticated");
    expect(container.textContent).toBe("The match");
    expect(renew).not.toHaveBeenCalled();
  });

  it("follows a sign-in that comes back only later", async () => {
    renew.mockImplementation(async () => new Response(null, { status: 503 }));
    useAuthProfileStore.setState({ status: "error" });
    const { container } = await open(Promise.resolve("The match"));
    expect(container.textContent).toBe("No such page");

    storeToken();
    await signIn("authenticated");
    expect(container.textContent).toBe("The match");
  });

  it("asks once: still a guest to the server, the visitor gets the missing page and no loop", async () => {
    const { container } = await open(Promise.resolve(renewal));
    await settle();

    expect(container.textContent).toBe("No such page");
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the session is over", 401],
    ["the sign-in cannot be renewed for now", 503]
  ])("shows the missing page when %s", async (_, status) => {
    renew.mockImplementation(async () => new Response(null, { status }));
    const { container } = await open(Promise.resolve("The match"));

    expect(container.textContent).toBe("No such page");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("leaves alone the page the visitor went to meanwhile", async () => {
    const answer = Promise.withResolvers<Response>();
    renew.mockReturnValue(answer.promise);
    const { root } = await open(Promise.resolve("The match"));
    act(() => root.unmount());

    answer.resolve(Response.json({ access_token: "fresh" }));
    await settle();
    expect(router.refresh).not.toHaveBeenCalled();
  });
});
