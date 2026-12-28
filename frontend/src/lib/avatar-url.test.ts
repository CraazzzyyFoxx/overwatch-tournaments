import { describe, expect, it } from "vitest";

import { smallAvatarUrl } from "@/lib/avatar-url";

const OWN = "/media/avatars/users/138/7cef7729b498";
const TWITCH = "https://static-cdn.jtvnw.net/jtv_user_pictures/ab-12-profile_image";
const DISCORD = "https://cdn.discordapp.com/avatars/1/abc.png";
const STEAM = "https://avatars.steamstatic.com/fef49e7f";

describe("smallAvatarUrl", () => {
  it.each([
    [`${OWN}.gif`, 40, `${OWN}.small.webp`],
    [`https://owt.example${OWN}.jpg`, 64, `https://owt.example${OWN}.small.webp`],
    ["https://owt.example/media/avatars/players/7/ab.png", 24, "https://owt.example/media/avatars/players/7/ab.small.webp"],
    [`${TWITCH}-300x300.png`, 35, `${TWITCH}-70x70.png`],
    [`${TWITCH}-300x300.jpeg`, 36, `${TWITCH}-150x150.jpeg`],
    [DISCORD, 32, `${DISCORD}?size=64`],
    [DISCORD, 33, `${DISCORD}?size=128`],
    [`${STEAM}_full.jpg`, 32, `${STEAM}_medium.jpg`]
  ])("%s at %i px", (url, size, expected) => {
    expect(smallAvatarUrl(url, size)).toBe(expected);
  });

  it.each([
    // Too large for the copy to stay sharp.
    [`${OWN}.gif`, 65],
    [`${TWITCH}-300x300.png`, 76],
    [DISCORD, 65],
    [`${STEAM}_full.jpg`, 33],
    // No copy exists, or this is one.
    [`${OWN}.small.webp`, 32],
    ["/media/avatars/teams/5/ab.png", 32],
    [`${DISCORD}?size=256`, 32],
    ["https://cdn.discordapp.com/embed/avatars/0.png", 32],
    ["https://example.com/a_full.jpg", 32],
    ["/avatar/3.png", 32]
  ])("%s at %i px stays", (url, size) => {
    expect(smallAvatarUrl(url, size)).toBe(url);
  });
});
