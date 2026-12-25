"use client";

import { useEffect } from "react";

import { PlayerStrip } from "@/components/cast/PlayerStrip";
import { realtimeClient } from "@/services/realtime.service";

export function PlayerStripScreen({ playerId }: Readonly<{ playerId: number }>) {
  useEffect(() => realtimeClient.keepAliveWhenHidden(), []);
  return (
    <div style={{ position: "fixed", inset: "0 0 auto" }}>
      <PlayerStrip playerId={playerId} />
    </div>
  );
}
