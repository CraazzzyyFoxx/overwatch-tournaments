# The Discord bot works for any game: release note

Every message, form and picture of the bot now takes its roles, icons, ranks and account from the module of the
game it is about. No line of the bot names a game, and a sixth game needs none (what it does need:
[`discord-service/README.md`](../../backend/discord-service/README.md), *Games*).

One migration ships: **`notifgame01`** (after `marvelrivals01`). It adds
`notification_workspace_config.discord_channels` (JSONB, `{}`). Downgrade drops the column, and with it the
channels organizers chose per game.

## 1. What changed

* **Roles.** Each game's module names its roles in Russian and English; cards, notifications, «My application»
  and the lineup picture use those names. A role with an icon is drawn by it (Overwatch, Marvel Rivals), one
  without is written by name (League of Legends), and a game with one role (Deadlock, VALORANT) shows none.
* **Notifications** name the game when the workspace runs more than one: «GNC · League of Legends».
* **Channels per game.** A workspace may give a game its own channel for mixes and for announcements
  (admin → workspace → Discord). A game without one uses the common channel, so nothing moves until an
  organizer sets it.
* **`/mix seat`** opens the mix the player is signed up for, else the newest open one, and has an optional `mix`
  field with every open mix. It used to open the newest one, whichever game it was.
* **Match logs through Discord** can be set up only for a game that reads them, Overwatch today:
  `rpc.discord.channel.upsert` and `backfill` answer 422 `discord_logs_unsupported` for the rest. The bot no
  longer watches a channel bound to such a tournament; the binding stays, and the admin screen offers to
  remove it.

## 2. Operator steps

1. Deploy the backend and the frontend from one revision, as `ops/deploy/remote-deploy.sh` does. The mix views
   lost `discipline_roles` and `discipline_flex`, so the bot and balancer-service must not be mixed across this
   release.
2. The same script uploads the new emoji after the migrations. This time there are **85**, because the names now
   start with the game's short name: 48 for Overwatch, 25 for VALORANT, 12 for Marvel Rivals. Until a role's emoji
   is there the card says the role in words; a missing rank badge is left out. If the job fails, run
   `make prod-discord-emoji`.
3. Run `python -m src.tools.sync_commands` once in the `discord-worker` container: `/mix seat` has a new field, and
   the bot never syncs its commands itself. Until then the command works without the field.

The old emoji (`owt_tank`, `owt_div_gold_3`, …) stay: messages already posted use them, and so does the previous
bot after a rollback. Rolling back the images needs no downgrade.

«Edit roles» on a «My seat» panel opened before the deploy is refused if the player had a role order: the button
spells it differently now. Opening the panel again gives a new button.
