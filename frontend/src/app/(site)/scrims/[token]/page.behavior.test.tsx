// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthProfileStore } from "@/stores/auth-profile.store";

import ScrimRoomPage from "./page";

const { getRoom } = vi.hoisted(() => ({ getRoom: vi.fn() }));

vi.mock("@/services/scrim.service", () => ({ default: { getRoom } }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useParams: () => ({ token: "share-token" }),
  usePathname: () => "/scrims/share-token",
  useSearchParams: () => new URLSearchParams("returnTo=/scrims"),
  useRouter: () => ({ replace: vi.fn() })
}));
vi.mock("@/app/(site)/tournaments/[slug]/pregame/[encounterId]/_components/PregameRoom", () => ({
  PregameRoom: () => "The room"
}));
vi.mock("@/app/(site)/tournaments/[slug]/pregame/[encounterId]/_components/RoomSkeleton", () => ({
  RoomSkeleton: () => "Loading"
}));

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = "";
  getRoom.mockReset().mockResolvedValue({ workspace_id: 1, discipline: "overwatch", encounter_id: 7, can_claim: false });
});

describe("/scrims/[token]", () => {
  it("asks for the room only once it is known who asks: to a guest there is no such room", async () => {
    useAuthProfileStore.setState({ status: "loading" });
    const container = document.body.appendChild(document.createElement("div"));
    await act(async () =>
      createRoot(container).render(
        <QueryClientProvider client={new QueryClient()}>
          <ScrimRoomPage />
        </QueryClientProvider>
      )
    );
    expect(getRoom).not.toHaveBeenCalled();
    expect(container.textContent).toBe("Loading");

    await act(async () => useAuthProfileStore.setState({ status: "authenticated" }));
    await vi.waitFor(() => expect(container.textContent).toBe("The room"));
    expect(getRoom).toHaveBeenCalledTimes(1);
  });
});
