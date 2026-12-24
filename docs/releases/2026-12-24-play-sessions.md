# Overwatch play sessions: release runbook

A player sees what they won and lost in a day of Overwatch, on which heroes, and what went well or badly: the
"Sessions" tab of their profile and `/session` in Discord. The figures are the growth of the Blizzard career the
collector already reads every two hours, kept as `rank.play_session` from this release on.

| What | Where |
| --- | --- |
| Table `rank.play_session`, `rank.account_profile.career_read_at`, `players.user.sessions_visible` (off), rank season `2666` becomes `26` | migration `playsess01` |
| Sessions written by the poll | stats-service |
| Play days, refresh | `GET /users/{id}/play-days`, `POST /users/{id}/play-days/refresh` |
| "Show my sessions on my profile" | `POST /me/sessions-visibility` |
| `/session` | discord-service, after a command sync |

**Do not wait with the backfill.** The five weeks before this release exist only in the dumps taken before
`careercur01` (2026-12-23), and the storage keeps a dump for 30 days: until about 2027-01-22. What was played between
the dump and the deploy becomes one session per account, so each day of waiting is a day nobody can look at.

Rehearsed on 2026-12-24 on those five weeks (1 253 accounts) with a deploy in the middle: 10 587 sessions, the second
run added none, and for 2 651 of 2 684 account queues the games add up to the growth of Blizzard's own counters. In the
other 33 the counters fell or jumped inside a season: another account behind the BattleTag, which is not counted.

## Deploy

1. Migrate, then deploy as usual:

   ```bash
   make prod-migrate
   ```

   The migration takes short locks on `players.user` and `players.social_account` and retries when refused; the season
   update touches the rank rows of the 6v6 mini-season only.
2. Wait until the new `stats-worker` runs and the old one is gone (`docker ps --filter name=stats-worker` shows the new
   tag, healthy). It is the one that reads the profiles, and the old one moves the totals without writing sessions, so
   everything below must come after it. The old one may have added a few ranks with the old season label:

   ```sql
   UPDATE rank.rank_snapshot SET season = 26 WHERE discipline = 'overwatch' AND season = 2666;
   ```

   Then read the plan. It streams one table out of the dump, some 20 seconds, and writes nothing:

   ```bash
   set -o pipefail
   cd /root/overwatch-tournaments
   export IMAGE_TAG=$(docker inspect owt-stats-svc-1 --format '{{.Config.Image}}' | sed 's/.*://')
   C="docker compose -f docker-compose.production.yml"
   career() {
     . /root/pg-backup/s3.env
     docker run --rm --env-file /root/pg-backup/s3.env dockerhub.timeweb.cloud/rclone/rclone:latest \
       cat "tw:$BUCKET/pg/moscow/2026-12-23/anak_v5-20261223-133253.dump" \
       | docker run --rm -i "$(docker inspect -f '{{.Image}}' db_postgres)" \
         pg_restore --data-only -n rank -t career_snapshot -f -
   }
   career | $C run --rm --no-deps -T -w /app stats-svc python -m scripts.backfill_play_sessions plan
   ```

   Expected: about 10 900 sessions of 720 accounts in the dump, 16 November to 23 December, some 440 of them published
   late, plus a few hundred from the dump to the release.
3. Apply it:

   ```bash
   career | $C run --rm --no-deps -T -w /app stats-svc python -m scripts.backfill_play_sessions apply
   ```

   It writes everything in one transaction or nothing at all, and only once: a dump cut short is refused, and so is a
   second run. The ids it added are in `audit_log`, action `play_session.backfill`.
4. Let OverFast serve an older copy of a profile for ten minutes instead of an hour, or the refresh a player asks for
   by opening the tab answers with the old figures. In `/root/overfast-api/.env`:

   ```bash
   PLAYER_STALENESS_THRESHOLD=600
   ```

   and restart OverFast. The sweep reads each profile every two hours, so its load on Blizzard does not change.
5. Publish the slash command. Discord shows it everywhere within the hour:

   ```bash
   $C exec -T discord-worker python -m src.tools.sync_commands
   ```

6. Open your own profile, tab "Sessions": the last day with play, and a private note above it. In Discord: `/session`.

## Rollback

The previous release ignores the table and the columns. To take only the backfilled sessions out again, after which
`apply` may run anew:

```sql
BEGIN;
DELETE FROM rank.play_session WHERE id IN (
  SELECT jsonb_array_elements_text(after_json -> 'sessions')::bigint
  FROM audit_log WHERE action = 'play_session.backfill'
);
INSERT INTO audit_log (source, action, entity_type) VALUES ('system', 'play_session.backfill_undone', 'play_session');
COMMIT;
```
