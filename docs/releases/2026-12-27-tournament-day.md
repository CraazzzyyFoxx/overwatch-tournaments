# Tournament day: release runbook

On 2026-12-26 five series of a cup were being played, 11 players streamed them to 60 viewers, and the site said that
nothing was live. This release makes a running tournament say what is happening now, and leads viewers to the streams
and players to their next step.

| What | Where |
| --- | --- |
| A series is in play once its pre-game room began, for at most 3 hours. The clocks an organizer sets by hand keep working as before | `services/encounter/live.py` of tournament-service |
| A running series names the map being played on the overview, in the matches, on its own page and in the tournaments list | `EncounterRead.games`, `lib/encounter/detail.ts` |
| A button to the streams on the home page, the community page and the overview while anybody is live; the Streams tab stands second during play and says how many channels are on air | `lib/tournament/watch.ts`, `tournament-section-nav.ts` |
| The page of a running match lists the players of both teams who are live | `EncounterLiveStreams.tsx` |
| "Your next step": one card from the sign-up to the last match, on the home page and on the overview. It checks a player in, or takes back the entry of one who cannot come | `lib/tournament/next-step.ts`, `components/registration/NextStepCard.tsx` |
| While check-in waits for the viewer, the tournament's header offers it instead of saying "Approved" | `TournamentRegisterButton.tsx` |
| Points stand next to the team, and a team that sits a Swiss round out is named in the table, the bracket and the matches | `StandingRead.bye_rounds`, `StandingsTable.tsx` |
| On a phone the matches in a profile are a list: the result, the opponent, the score | `users/components/matches/MatchRow.tsx` |
| Team records count draws; the Maps tab shows the pool of the rounds without their own; during play the Participants tab shows teams and roles | `tournamentTeams.model.ts`, `useTournamentMapPool.ts`, `RosterParticipantsView.tsx` |

## Deploy

Deploy the release as usual. It has no migration and no new settings. Do it when no cup is being played: the update
restarts the services in the middle of matches.

For about a minute old and new containers answer side by side. The reads that changed have new cache keys, so neither
side serves what the other one stored.

## Check

1. During the next cup, open its overview once captains are in their rooms: "Playing now" lists the series, and
   `/encounters` counts them under "Live". The list of all tournaments' matches is cached for 5 minutes and may lag that
   long.
2. Open the home page while somebody streams: the featured tournament has a "Watch" button.
3. During check-in, open the overview as a player who has not checked in: the first card offers it.

## Rollback

Go back to the previous images. Nothing is stored in a new form.
