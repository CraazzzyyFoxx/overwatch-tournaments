# Marvel Rivals without marvelrivalsapi.com: release note

marvelrivalsapi.com has answered 502 to every request, pictures included, since about 2026-12-19. Marvel Rivals now has
other sources and needs no API key. No migration ships.

| Data | Source |
| --- | --- |
| Ranks | RivalsTracker, the API behind its site: `GET /player/{uid}`, then `POST /update-player/{uid}` for the next poll |
| Current season | Its number, `season` of RivalsTracker's `GET /heroes/stats`, cached for 6 hours. The `season_key` setting is gone |
| Heroes | The role categories of the Marvel Rivals Wiki on Fandom |
| Maps | A list in `backend/shared/disciplines/marvel_rivals/catalog_sync.py`: a new map is a line of code |
| Pictures | `rivalstracker.com/images`, copied to our bucket |

## What changes for players

- A rank counts only once the season's placement matches are finished. Before that the game files a default tier with no
  games and then an estimate; of 25 open profiles checked, 7 had nothing else.
- A hidden profile has no rank, and hiding it retires the rank collected while it was open.
- A UID RivalsTracker does not know gets no new rank. A player gets into its database by searching for their in-game name
  on rivalstracker.com. Hidden and unknown profiles are checked every two days, open ones every six hours.

## Deploy

1. Deploy as usual. `MARVEL_RIVALS_API_KEY` is no longer read and can be deleted from the stats environment.
2. As a superuser, run the Marvel Rivals catalog sync in the admin. Production has no Marvel Rivals heroes, maps or modes
   before it. Expect 3 modes, 18 maps and 56 heroes, all with pictures.

Both sources were checked from the production host on 2026-12-26: every answer came with 200 and in full.

## If it breaks

RivalsTracker promises nothing: its API is undocumented and may change or close without notice. The collection page in
the admin shows the upstream's state and the share of failed fetches; `unreadable profile` in the fetch log means that
the answer has changed and names the field. Failed fetches back off and keep the ranks already collected; those count
for 30 days after the last successful poll. The site's owner is at `contact@rivalstracker.com`.

## Rollback

Deploy the previous tag. There is nothing to undo in the database, but the previous version collects no ranks: its source
is dead.
