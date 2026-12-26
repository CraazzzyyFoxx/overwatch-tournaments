# Reasons and the schedule: release runbook

A player learns why an entry is incomplete or rejected, that teams were formed without them, and that the bot cannot
write to them. The public schedule names every stage, with or without a time.

| What | Where |
| --- | --- |
| An organizer writes one line of reason with "Incomplete" and "Rejected". Only the player and the organizers see it | `registration.registration_entry.status_reason`, `rpc.tournament.reg_reject`, `reg_update` |
| Notifications: `registration.incomplete`, the reason in `registration.rejected`, `tournament.reserve` for whoever is on no team once teams are formed | `shared/services/notifications.py`, `services/notifications/lifecycle.py` |
| "The bot cannot write to you" in the player's own entry, with a check that sends the refused message again | `GET /api/v1/notifications/discord-dm`, `POST /api/v1/notifications/discord-dm/check` |
| Every stage in the public schedule: "on, round 1 of 5" or "time not announced" | `tournamentSchedule.model.ts`, `PhaseTimeline.tsx` |
| After an organizer starts a stage, the site asks when the next one begins. The question can be skipped | `NextStageTimeDialog.tsx` |

## Deploy

1. Deploy when no organizer is reviewing entries or forming teams. While old and new containers run side by side, a new
   tournament-service can send a kind that an old app-service or bot does not know. That one Discord message is then
   lost; the notification on the site stays. Where the services are updated one by one, the order is the bot,
   app-service, tournament-service.
2. The migration `regreason01` adds one empty nullable column. It is instant and gives up after three seconds if the
   table is busy: run the deploy again then.

## Check

1. Mark a test entry incomplete with a reason: its player gets a notification, and the entry shows the reason.
2. Open the public participants list as a guest: the reason is nowhere.
3. Open the overview of a tournament with two stages: both stand in the schedule.

## Rollback

Go back to the previous images. The column may stay: the old code does not read it. `alembic downgrade cast04` drops it
together with the reasons already written.
