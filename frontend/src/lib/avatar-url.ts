// Made by `upload_avatar` (backend/shared/clients/s3/upload.py) for accounts and players only.
const OWN = /^((?:https?:\/\/[^/?#]+)?\/media\/avatars\/(?:users|players)\/[^?#]+)\.(?:gif|png|jpg|webp)$/;
const TWITCH = /^(https:\/\/static-cdn\.jtvnw\.net\/.+)-300x300(\.\w+)$/;
const DISCORD = /^https:\/\/cdn\.discordapp\.com\/avatars\/[^?#]+$/;
const STEAM =
  /^(https:\/\/(?:avatars(?:\.[\w-]+)?\.steamstatic\.com|steamcdn-a\.akamaihd\.net)\/[^?#]+)_full\.jpg$/;

/**
 * The address of the smallest copy of an avatar that is still sharp at `size` CSS px on a 2x screen, or `url` itself
 * when there is none. An own upload may lack its copy, so the caller falls back to `url` when it fails to load.
 */
export function smallAvatarUrl(url: string, size: number): string {
  if (size <= 64 && !url.endsWith(".small.webp") && OWN.test(url)) return url.replace(OWN, "$1.small.webp");
  if (size <= 75 && TWITCH.test(url)) return url.replace(TWITCH, size <= 35 ? "$1-70x70$2" : "$1-150x150$2");
  if (size <= 64 && DISCORD.test(url)) return `${url}?size=${size <= 32 ? 64 : 128}`;
  if (size <= 32 && STEAM.test(url)) return url.replace(STEAM, "$1_medium.jpg");
  return url;
}
