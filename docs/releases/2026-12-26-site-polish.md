# Public site fixes: release runbook

Fixes defects of the public site found by looking at production on 2026-12-26.

| What | Where |
| --- | --- |
| The sitemap lists every public tournament, community, player and help article; it used to hold two addresses | `frontend/src/app/sitemap.ts` |
| The grand final is back on the phone bracket | `bracket/MobileBracket.tsx`, `bracket/bracketData.ts` |
| "Live" in the tournaments list counts and shows the tournaments that are being played, not those that sign up or check in | the `underway` filter and facet of tournament-service |
| The cookie notice takes less than half its former height on a phone, and a first-time visitor gets no card about a new version | `CookieConsent.tsx`, `notifications/FloatStack.tsx` |
| A failed read on the server leaves one line in the frontend's log | `frontend/src/lib/api/fetch.ts` |
| Smurf, throw and other anomaly labels are shown only to those who may edit analytics | `rpc.analytics.*`, `gateway/internal/analytics/routes.go` |
| The analytics and streaks of a hidden tournament answer 404 to those who may not see it | `rpc.analytics.get_analytics`, `rpc.analytics.get_streaks` |
| Tournament pages no longer jump while they load | `frontend/src/app/(site)/tournaments/[slug]/` |
| A date range is spelled the same on the server and in every browser. A long dash instead of a short one made React draw the tournament page again | `frontend/src/lib/datetime/formatter.ts` |
| Lists load a small copy of an avatar, and only when it comes near the screen | `<key>.small.webp` in S3, `frontend/src/lib/avatar-url.ts`, `components/ui/avatar.tsx` |
| An uploaded avatar that cannot be decoded, or has too many pixels, is refused with a message | app-service, identity-service |

## Avatars

An avatar in a list is 22 to 40 px, and the browser downloaded the original for it, up to 4.6 MB. Every new avatar of an
account or a player now gets a WebP copy that fits 128x128 px, the first frame of an animation, beside the original:
`avatars/users/138/7cef7729b498.gif` and `avatars/users/138/7cef7729b498.small.webp`. The database still holds the
address of the original. Avatars from Twitch, Discord and Steam come in the size those services already have. Large
avatars, like the one in the profile's header, stay the original with its animation.

A picture may have at most 16.8 million pixels (4096x4096), a JPEG 50 million.

## Deploy

1. Deploy the release as usual. It has no migration. Until the next step a list asks for a copy that is not there and
   then shows the original.
2. Make the copies of the avatars that are already uploaded. 59 files weighed 25.7 MB on 2026-12-26:

   ```bash
   export IMAGE_TAG=$(docker inspect owt-identity-svc-1 --format '{{.Config.Image}}' | sed 's/.*://')
   C="docker compose -f docker-compose.production.yml"
   $C run --rm --no-deps -T -w /app identity-svc python -m scripts.backfill_small_avatars --dry-run
   $C run --rm --no-deps -T -w /app identity-svc python -m scripts.backfill_small_avatars
   ```

   `failed to store` must be 0. A file it cannot read is named and skipped: the site keeps showing its original. A second
   run makes only what is still missing.
3. Open <https://owt.craazzzyyfoxx.me/users>: the avatars from `/media/` end in `.small.webp`. nginx remembers a missing
   file for a minute, so give it that long.

## Rollback

Go back to the previous images. The copies may stay: the old frontend does not ask for them, and the old backend deletes
them together with the original when the avatar is replaced or removed. An avatar uploaded while the old images run has
no copy, so run the backfill again after the next deploy.
