import type { Locator, Page } from "@playwright/test";
import { expect, openPage, test } from "../support/fixtures";
import { listTeams } from "../support/flows";
import { draftBoard, pickFirstSafe, seedDraft } from "../support/team-formation";

// A rehearsal of a live draft: four captains and the organizer sit in the room at once, each in a browser context of
// their own. Every pick and every organizer action goes through the interface, and all five pages must follow it.

const CAPTAINS = 4;
const PICKS = CAPTAINS * 4;

type Selection = { name: string; role: string; card: Locator };
type Made = { no: number; name: string; how: "pick" | "autopick" | "override" };

/** The room names people without the BattleTag's number. */
const nameOf = (handle: string) => handle.split("#")[0];

/** Whose pick it is, as an index into the captains: 0 1 2 3, then 3 2 1 0, and again. */
const seatAt = (no: number) => {
  const inRound = (no - 1) % CAPTAINS;
  return Math.floor((no - 1) / CAPTAINS) % 2 === 0 ? inRound : CAPTAINS - 1 - inRound;
};

/** The band with the clock: named by the pick it is on. */
const turnBand = (page: Page, no: number) => page.getByRole("region", { name: `Pick ${no} of ${PICKS}`, exact: true });

/** Selects the `nth` player the pool offers this viewer; the player's card opens with the pick's button. */
async function select(page: Page, nth = 0): Promise<Selection> {
  const pool = page.getByRole("list", { name: "Players", exact: true });
  const label = await pool.getByRole("button", { name: /^Select .+ as /, disabled: false }).nth(nth).getAttribute("aria-label");
  const [, name, role] = /^Select (.+) as (.+)$/.exec(label!)!;
  await pool.getByRole("button", { name: label!, exact: true }).click();
  return { name, role: role.toLowerCase(), card: page.getByRole("dialog", { name }) };
}

const confirmPick = ({ name, role, card }: Selection) =>
  card.getByRole("button", { name: `Pick ${name} as ${role}`, exact: true }).click();

/** Confirms the organizer's action in its dialog. */
const confirmAction = (page: Page, action: string) =>
  page.getByRole("alertdialog").getByRole("button", { name: action, exact: true }).click();

/** Lets the test cut the page's network and give it back; call it before the page opens the room. */
async function cuttable(page: Page) {
  let down = false;
  const cuts: (() => Promise<void>)[] = [];
  // `setOffline` leaves a socket that is already open up, so the test closes both of its ends.
  await page.routeWebSocket(/\/realtime\/ws$/, (socket) => {
    if (down) {
      void socket.close();
      return;
    }
    const server = socket.connectToServer();
    cuts.push(async () => {
      await server.close();
      await socket.close();
    });
  });
  return async (offline: boolean) => {
    down = offline;
    await page.context().setOffline(offline);
    if (offline) await Promise.all(cuts.splice(0).map((cut) => cut()));
  };
}

test("four captains and the organizer draft in five open rooms, from the start to the exported teams", async ({
  adminApi,
  makeUser,
  page: organizer,
  pageAs,
  pageErrors,
}) => {
  const d = await seedDraft(adminApi, makeUser, { captains: CAPTAINS });
  const captains: Page[] = [];
  for (const user of d.captains) captains.push(await pageAs(user));
  const setOffline = await cuttable(captains[3]);
  const rooms = [...captains, organizer];
  const board = () => draftBoard(adminApi, d.session.id);
  /** What the finished table must say, pick by pick. */
  const made: Made[] = [];

  /** Every page shows pick `no` and its team; its captain alone is told that it is their turn. */
  const expectTurn = async (no: number, { paused = false } = {}) => {
    const seat = seatAt(no);
    for (const [i, room] of rooms.entries()) {
      const mine = i === seat;
      const line = paused ? (mine ? "Paused, your turn" : "Paused, picking") : mine ? "Your turn" : "Picking now";
      const who = i < CAPTAINS ? `captain ${i + 1}` : "the organizer";
      await expect(turnBand(room, no).getByText(line, { exact: true }), `pick ${no}: "${line}" for ${who}`).toBeVisible();
      await expect(turnBand(room, no).getByTitle(d.captainTags[seat], { exact: true }), `pick ${no}: ${who} sees the team`).toBeVisible();
      await expect(room, `pick ${no}: the tab of ${who}`).toHaveTitle(mine && !paused ? "● Your turn" : /^(?!● )/);
      await expect(room.getByRole("tab", { name: `Available ${PICKS - no + 1}`, exact: true })).toBeVisible();
    }
  };

  /** Pick `no` took `name`: every page moves on to the next turn and shows whom it brought. */
  const expectPicked = async (no: number, name: string, how: Made["how"] = "pick") => {
    made.push({ no, name, how });
    await expectTurn(no + 1);
    for (const room of rooms) {
      await expect(turnBand(room, no + 1).getByRole("listitem").filter({ hasText: name }).first(), `pick ${no} in every room`).toBeVisible();
    }
  };

  /** Every page counts down to the server's deadline; returns it. */
  const expectClock = async () => {
    const deadline = Date.parse((await board()).current_pick!.clock_expires_at!);
    for (const room of rooms) {
      await expect
        .poll(
          async () => {
            const [minutes, seconds] = (await room.getByRole("timer").innerText()).split(":").map(Number);
            return Math.abs(minutes * 60 + seconds - (deadline - Date.now()) / 1000);
          },
          { message: "seconds between the page's clock and the server's" }
        )
        .toBeLessThan(3);
    }
    return deadline;
  };

  const pick = async (no: number) => {
    const selection = await select(captains[seatAt(no)]);
    await confirmPick(selection);
    await expectPicked(no, selection.name);
  };

  await test.step("everybody waits in the room and the start reaches them", async () => {
    for (const room of rooms) {
      await openPage(room, `/draft/${d.tournament.id}`);
      // The fixed cookie banner covers the bottom of the pool on first visit.
      await room.getByRole("button", { name: "Decline analytics" }).click();
      await expect(room.getByText("Not started", { exact: true })).toBeVisible();
    }
    await expect(organizer.getByText(`${CAPTAINS} of ${CAPTAINS} captains here`)).toBeVisible();
    await adminApi.post(`${d.lifecycle}/start`);
    await expectTurn(1);
    await expectClock();
  });

  await test.step("only the captain on the clock can pick; the others line their pick up", async () => {
    const first = await select(captains[0]);
    const lined = [await select(captains[1], 1), await select(captains[2]), await select(captains[3])];
    for (const { card } of lined) {
      await expect(card.getByRole("button", { name: "Waiting for your turn" })).toBeDisabled();
      await expect(card.getByRole("button", { name: /^Pick / })).toHaveCount(0);
    }
    await confirmPick(first);
    await expectPicked(1, first.name);
    // Captains 3 and 4 wanted the same player: their cards say who took them.
    for (const { name, card } of lined.slice(1)) {
      expect(name).toBe(first.name);
      await expect(card.getByText(`Drafted · ${d.captainTags[0]}`)).toBeVisible();
      await card.getByRole("button", { name: "Close", exact: true }).click();
    }
    // Captain 2's own choice waited for the turn.
    await confirmPick(lined[0]);
    await expectPicked(2, lined[0].name);
  });

  await test.step("two rounds of the snake, captain 4 picking twice in a row", async () => {
    for (let no = 3; no <= 8; no++) await pick(no);
  });

  const controls = organizer.getByRole("group", { name: "Organizer controls" });
  const control = (name: string) => controls.getByRole("button", { name, exact: true });
  const more = async (item: string) => {
    await control("More actions").click();
    await organizer.getByRole("menuitem", { name: item, exact: true }).click();
  };

  await test.step("the organizer adds time, pauses and resumes", async () => {
    const before = await expectClock();
    await control("+30s").click();
    await expect.poll(async () => Date.parse((await board()).current_pick!.clock_expires_at!) - before).toBe(30_000);
    await expectClock();

    await control("Pause").click();
    await expectTurn(9, { paused: true });
    const { card, ...lined } = await select(captains[0]);
    await expect(card.getByRole("button", { name: "Waiting for your turn" }), "nobody picks in a pause").toBeDisabled();
    await control("+15s").click();
    await expect(organizer.getByText("Added 15 seconds to the clock.")).toBeVisible();
    // A page that opens the room in the pause reads the same time left as those that saw it stop.
    await captains[1].reload();
    await expectTurn(9, { paused: true });
    await expect
      .poll(async () => new Set(await Promise.all(rooms.map((room) => room.getByRole("timer").innerText()))).size, "one time left on every page")
      .toBe(1);
    await expect(organizer.getByRole("timer")).toHaveText(/^5:[0-5]\d$/);
    await control("Resume").click();
    await expectTurn(9);
    // The pause itself comes on top of the 45 seconds added.
    expect(await expectClock()).toBeGreaterThan(before + 45_000);
    await expect(card.getByRole("button", { name: `Pick ${lined.name} as ${lined.role}`, exact: true }), "the choice outlives the pause").toBeEnabled();
    await card.getByRole("button", { name: "Close", exact: true }).click();
  });

  await test.step("the organizer autopicks, rolls the pick back and the captain makes it again", async () => {
    await more("Autopick now");
    await confirmAction(organizer, "Autopick now");
    await expect.poll(async () => (await board()).picks[8].status).toBe("autopicked");
    const { picks, players } = await board();
    await expectPicked(9, nameOf(players.find((player) => player.id === picks[8].picked_player_id)!.identity!.handle), "autopick");

    await control("Roll back pick 9").click();
    await confirmAction(organizer, "Roll back pick 9");
    made.pop();
    // A rollback leaves the draft paused, with the player back in the pool.
    await expectTurn(9, { paused: true });
    await control("Resume").click();
    await expectTurn(9);
    await expectClock();
    await pick(9);
  });

  const reason = "The captain lost power";
  await test.step("the organizer picks for a captain, with a reason", async () => {
    const { name, role, card } = await select(organizer);
    const override = card.getByRole("button", { name: `Pick ${name} as ${role} for the captain`, exact: true });
    await expect(override, "not without a reason").toBeDisabled();
    await card.getByRole("textbox", { name: "Override reason" }).fill(reason);
    await override.click();
    await expectPicked(10, name, "override");
  });

  await test.step("a reloaded captain and one who lost the connection come back to the right turn and clock", async () => {
    await captains[2].reload();
    await expectTurn(11);
    await expectClock();

    await setOffline(true);
    await expect(captains[3].getByText("Reconnecting…")).toBeVisible();
    const missed = await select(captains[2]);
    await confirmPick(missed);
    await expect(turnBand(organizer, 12)).toBeVisible();
    await expect(turnBand(captains[3], 11), "the offline page has not heard of it").toBeVisible();
    await setOffline(false);
    await expectPicked(11, missed.name);
    await expectClock();
    // Every request of the offline page failed on purpose.
    pageErrors.splice(0, pageErrors.length, ...pageErrors.filter((error) => !error.includes("ERR_INTERNET_DISCONNECTED")));
  });

  await test.step("the captains finish and every page shows the finished table", async () => {
    for (let no = 12; no < PICKS; no++) await pick(no);
    const last = await select(captains[seatAt(PICKS)]);
    await confirmPick(last);
    made.push({ no: PICKS, name: last.name, how: "pick" });
    for (const room of rooms) {
      await expect(room.getByText("Finished", { exact: true })).toBeVisible();
      const table = room.getByRole("table", { name: "Team rosters" });
      await expect(table.getByRole("row")).toHaveCount(CAPTAINS + 1);
      for (const { no, name, how } of made) {
        const team = room.getByRole("rowheader", { name: nameOf(d.captainTags[seatAt(no)]), exact: true });
        await expect(
          table.getByRole("row").filter({ has: team }).getByRole("button", { name: new RegExp(`^${name} · .* · ${how} ${no}$`) }),
          `pick ${no} in its team's row`
        ).toBeVisible();
      }
    }
  });

  await test.step("the journal keeps what the organizer did", async () => {
    await control("Journal").click();
    const log = organizer.getByRole("dialog", { name: "Draft journal" }).getByRole("log");
    for (const entry of ["+30 s to the turn", "Draft paused", "+15 s to the turn", "Pick 9 rolled back", reason, "Draft finished"]) {
      await expect(log.getByText(entry, { exact: true })).toBeVisible();
    }
  });

  await test.step("the export creates the drafted teams", async () => {
    await openPage(organizer, `/admin/tournaments/${d.tournament.id}/teams/draft`);
    await organizer.getByRole("button", { name: "Export to teams" }).click();
    await expect.poll(async () => (await listTeams(adminApi, d.tournament.id)).length).toBe(CAPTAINS);
    const teams = await listTeams(adminApi, d.tournament.id);
    for (const [seat, tag] of d.captainTags.entries()) {
      const team = teams.find(({ captain_id, players }) => players.find((player) => player.user_id === captain_id)?.name === tag);
      const drafted = made.filter(({ no }) => seatAt(no) === seat).map(({ name }) => name);
      expect(team?.players.map((player) => nameOf(player.name)).sort(), `the team of ${tag}`).toEqual([nameOf(tag), ...drafted].sort());
    }
  });
});

test("an organizer's action stays on the turn it was opened on, whoever picks under it", async ({ adminApi, makeUser, page }) => {
  const d = await seedDraft(adminApi, makeUser, { start: true });
  const board = () => draftBoard(adminApi, d.session.id);
  await openPage(page, `/draft/${d.tournament.id}`);
  await page.getByRole("button", { name: "Decline analytics" }).click();
  const controls = page.getByRole("group", { name: "Organizer controls" });
  const more = controls.getByRole("button", { name: "More actions" });
  const autopick = page.getByRole("menuitem", { name: /^Autopick now/ });
  const dialog = page.getByRole("alertdialog");

  /** The captain on the clock picks, and the organizer's page has heard of it; returns what it says about the pick. */
  const captainPicks = async () => {
    const { current_pick: pick, teams } = await board();
    const team = teams.find(({ id }) => id === pick!.draft_team_id)!;
    await pickFirstSafe(d.captains.find(({ id }) => id === team.captain_auth_user_id)!.api, pick!.id);
    // An open dialog hides the room behind it from the accessibility tree.
    const next = page.getByRole("region", { name: `Pick ${pick!.overall_no + 1} of 8`, exact: true, includeHidden: true });
    await expect(next).toBeVisible();
    return `Pick ${pick!.overall_no} is already made: ${nameOf(team.name)} took `;
  };
  const expectOnClock = async (no: number) => {
    const { current_pick, picks } = await board();
    expect(current_pick).toMatchObject({ overall_no: no, status: "on_clock" });
    expect(picks.filter(({ status }) => status === "completed"), "only the captains picked").toHaveLength(no - 1);
  };

  await test.step("autopick", async () => {
    await more.click();
    await autopick.click();
    await expect(dialog.getByText(`Autopick for ${nameOf(d.captainTags[0])}?`)).toBeVisible();
    const said = await captainPicks();
    await expect(dialog.getByText(said)).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expectOnClock(2);
  });

  await test.step("rollback", async () => {
    await controls.getByRole("button", { name: "Roll back pick 1", exact: true }).click();
    await expect(dialog.getByText("goes back on the clock, and the draft is paused")).toBeVisible();
    const said = await captainPicks();
    await expect(dialog.getByText(said)).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expectOnClock(3);
    // The server says the same to a page that has not heard of the newer pick.
    const { picks } = await board();
    for (const body of [{ expected_pick_id: picks[0].id }, { expected_pick_id: picks[1].id, expected_player_id: picks[0].picked_player_id }]) {
      const late = await adminApi.raw("POST", `${d.lifecycle}/rollback`, { body });
      expect(late.status()).toBe(409);
      expect(await late.text()).toContain("rollback_not_last_pick");
    }
    await expectOnClock(3);
  });

  await test.step("a pick for a captain", async () => {
    // `pickFirstSafe` takes the weakest player left, `select` the strongest: the organizer's stays free.
    const { name, card } = await select(page);
    await card.getByRole("textbox", { name: "Override reason" }).fill("The captain is away");
    const said = await captainPicks();
    await expect(card.getByText(said)).toBeVisible();
    await expect(card.getByRole("button", { name: /for the captain$/ })).toHaveCount(0);
    await card.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(page.getByRole("dialog", { name })).toHaveCount(0);
    await expectOnClock(4);
  });

  await test.step("in a pause the autopick and a pick for a captain wait for the resume", async () => {
    await controls.getByRole("button", { name: "Pause", exact: true }).click();
    await more.click();
    await expect(autopick).toBeDisabled();
    await expect(autopick).toContainText("The draft is paused. Resume when you're ready.");
    await page.keyboard.press("Escape");
    const { card } = await select(page);
    await card.getByRole("textbox", { name: "Override reason" }).fill("The captain is away");
    await expect(card.getByText("The draft is paused. Resume when you're ready.")).toBeVisible();
    const override = card.getByRole("button", { name: /for the captain$/ });
    await expect(override).toBeDisabled();
    await controls.getByRole("button", { name: "Resume", exact: true }).click();
    await override.click();
    await expect.poll(async () => (await board()).picks[3]).toMatchObject({ status: "completed", is_admin_override: true });
  });
  await adminApi.post(`${d.lifecycle}/cancel`);
});
