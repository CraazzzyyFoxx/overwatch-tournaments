# Play sessions are public by default: release note

Everybody sees a player's Overwatch sessions until the player turns off **Show my sessions on my profile** (account
settings, **Privacy**). Since [play sessions](./2026-12-24-play-sessions.md) shipped in 2.16.0 it was the other way
round: nobody did until the player turned it on. The platform's owner decided this on 2026-12-24.

| What | Where |
| --- | --- |
| `players.user.sessions_visible` is on by default, and turned on for the players already here | migration `sessvis01` |
| `GET /users/{id}/play-days` answers anybody; 403 `sessions_private` only for a player who hid their sessions | stats-service |
| The "Sessions" tab on other people's profiles, the way to the switch on one's own | frontend |
| What the public profile shows | privacy policy, `/docs`, `/changelog` 2.17.0 |

An account hidden from the public profile and a career closed in the game still do not show. `/session` in Discord
reads the caller's own sessions only.

On production on 2026-12-24 this opens the sessions of 684 players. 312 of them have never signed in to the site, so
they have no switch until they sign in and link their player.

## Deploy

1. Find who turned the switch on and off again since 2.16.0. For the column they look like a player who never touched
   it, and the migration would open their sessions against their will. The gateway's log names the login:

   ```bash
   docker logs owt-gateway-1 2>&1 | grep '"route":"/api/v1/me/sessions-visibility"' | grep '"status":200' \
     | grep -o '"user_id":[0-9]*' | sort -u
   ```

   The log starts with the container, so look before the gateway is replaced. Nobody had pressed it by 11:54 UTC on
   2026-12-24. If the list is not empty, keep the logins that have it off now:

   ```sql
   SELECT auth_user_id FROM players."user" WHERE auth_user_id IN (…) AND NOT sessions_visible;
   ```

2. Migrate, then deploy as usual:

   ```bash
   make prod-migrate
   ```

   The migration takes a short exclusive lock on `players.user` and retries when refused. The 2.16.0 services read the
   new value correctly, so sessions open at this step; the tab on other people's profiles follows within the caches'
   five minutes.
3. Hide again whoever step 1 found:

   ```sql
   UPDATE players."user" SET sessions_visible = false WHERE auth_user_id IN (…);
   ```

## Somebody without a login asks to hide their sessions

```sql
UPDATE players."user" SET sessions_visible = false WHERE id = …;
```

The API refuses at once, the tab leaves the profile within five minutes.

## Rollback

`alembic downgrade playsess01` closes everybody's sessions, also of a player who wanted them shown. Without it the
previous images keep showing the sessions.
