# Marvel Rivals: release note

> marvelrivalsapi.com died before this release was used. Ranks and the catalog have other sources and no API key since
> [2026-12-26](./2026-12-26-marvel-rivals-source.md); what follows about that API, its key and `season_key` is history.

This release adds **Marvel Rivals** (`marvel_rivals`, short name `MR`) as the fifth installed game. Workspaces can
run 6v6 tournaments and mixes, sync the hero and map catalog and collect ranks by UID. **Match import is not
included.** The catalog and rank integrations still need a live check against the unofficial
[marvelrivalsapi.com](https://marvelrivalsapi.com) API before operators rely on them.

One migration ships: **`marvelrivals01`** (after `rankcareer03`). It inserts the `catalog.discipline` row and seeds
`marvel_rivals.rank_collection` in `settings`. Downgrade removes both rows; foreign keys prevent removing a
discipline that is already in use.

## 1. What shipped

### 1.1 The Marvel Rivals module (`backend/shared/disciplines/marvel_rivals/`)

* **Identity.** The `marvel_rivals` provider takes a UID of 1–20 ASCII digits. It is self-declared and **never
  verified**: there is no OAuth sign-in or ownership proof. A successful rank lookup does not change that.
  **Mix signup requires Discord only**, not a UID. The Discord signup card now asks for the game's own account
  only when its provider supports OAuth.
* **Formats.** `role_queue_6v6` enforces 2 Vanguards, 2 Duelists and 2 Strategists. `open_6v6` has no role quotas.
  The rated dimension is `player_role`; Full flex is available. The best fresh native rank across a player's
  accounts applies to all three roles.
* **MRC hero ban/lock** (`marvel_rivals_mrc_ban_lock`). Each team bans three heroes and locks two. A lock is a
  `protect` action. The teams ban in first–second order, lock in reverse order, repeat, then ban once more each.
  From game 2 the previous game's winner bans first.
* **Catalog.** The sync reads `/api/v1/heroes` and `/api/v1/maps` with `x-api-key`. It imports heroes by class
  and maps for Domination, Convoy and Convergence. Each mode uses its first map's art. A separate client downloads
  images without sending the key.

### 1.2 Native ladder and assets

The **23-tier ladder** runs from Bronze III through Celestial I (seven tiers with three divisions each), then
Eternity and One Above All. The API's `level` decides the tier, not the score. The collector clamps `rank_score`
into that tier's band for the grid: 100 points per division starting at 3000, **5100–5599** for Eternity and
**5600+** for One Above All. For example, an Eternity score of 5700 counts as 5599, not One Above All.

The game icon (`icon.png`) comes from the official Steam client icon. The nine rank badges and three role icons
are in-game art from the Marvel Rivals Fandom wiki. Divisions of a tier share one badge, so the Discord emoji
sync adds nine pictures, not 23.

### 1.3 Rank collection

`stats-worker` runs the collector **on by default**, for registrations only, at a six-hour interval per account.
It polls unverified UIDs. The scheduled tick skips collection without an API key.

* The collector reads `/api/v2/seasons?current=true` and selects the latest `player.info.rank_game_season`
  entry whose `update_time` falls in that season (start inclusive, end exclusive if present). A profile with
  only last season's entry has **no current rank**. If the season window is unavailable, the collector defers
  the fetch instead of clearing a rank. An operator can set `season_key` in `marvel_rivals.rank_collection`
  to the exact numeric key as a string to bypass the window lookup.
* Scheduled and priority requests share one Redis counter per minute, `marvel_rivals:rl:<minute>`. The collector
  stops at half the default budget: **15 of 30 requests/min**, not 15 players. Season, profile and update calls
  count against it. A successful `/api/v1/player/{uid}/update` blocks another update for that UID for 30 minutes;
  a failed request releases the lock. HTTP 429 sets a shared `marvel_rivals:cooldown` for `Retry-After` seconds
  (60 by default). Catalog sync is outside the worker's window.

## 2. Operator steps

1. Check the migration heads and the live payloads described below before rollout. Apply `marvelrivals01`
   and deploy the backend and frontend from the same revision.
2. Set `MARVEL_RIVALS_API_KEY` in the stats environment for both `stats-svc` and `stats-worker` (see
   `backend/env/stats.env.example`). If `STATS_DISCIPLINES` is set, include `marvel_rivals`. The optional
   `MARVEL_RIVALS_REQUESTS_PER_MINUTE` defaults to 30. If you change it, also adjust `rate_limit_per_minute`
   in `marvel_rivals.rank_collection`: the migration persists 15. Restart the stats processes with these settings.
3. Publish the game icon from `backend/`:

   ```sh
   uv run python scripts/publish_discipline_assets.py --discipline marvel_rivals --file ../frontend/public/disciplines/marvel_rivals/icon.png --key assets/marvel_rivals/icon.png --publish
   ```

4. As a superuser, run the Marvel Rivals catalog sync in admin (`POST /api/v1/admin/catalog-sync/marvel_rivals`).
   Read the result with `GET` on the same route and check the heroes, maps, modes and images.
5. The deploy script (`ops/deploy/remote-deploy.sh`) already syncs Discord emoji after migrations. Run
   `make prod-discord-emoji` from the repository root by hand only if the badges change outside a deployment.
6. Enable Marvel Rivals in the workspace's game list (`disciplines_enabled` must include `marvel_rivals`).

## 3. Deferred

* **Live API validation and match import (Phase C).** No API key or custom match was available for a live data
  check. Catalog sync and rank collection use placeholder response shapes from the documentation. Reconcile both
  with live payloads, including current-season and last-season-only profiles. Check a real custom match before
  implementing import or search. Tracker links are not accepted; falling back to the tournament game's map when
  a match lacks one is also deferred.
* **Database checks.** Neither migration upgrade nor downgrade has been exercised on a database. There is no
  database-backed test of the Marvel Rivals `native_ranks` query. If develop gains another migration before
  this merges, re-parent `marvelrivals01` onto the new head so there is one head before deployment.
* **Rank and identity UI.** No match-date rank (`native_rank_at`), per-game defaults or `season_key` field in
  `RankSettingsPanel`. The UID provider has no profile URL or brand mark; it uses a fallback glyph, separate
  from the published game icon.
* **Other scope.** No achievements, analytics, profile statistics, leaderboards, custom match screen or PC/console
  split. Discord still shows raw role codes such as `vanguard`. The frontend changelog entry and a listing of
  the MRC preset in the balancer's OpenAPI examples are deferred; the preset itself is available.
