"""The mix ranker's formulas and its history fold (mixtura-ranker by @dmelackov)."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase

REPO_BACKEND_ROOT = Path(__file__).resolve().parents[2]
BALANCER_SERVICE_ROOT = REPO_BACKEND_ROOT / "balancer-service"
for candidate in (str(REPO_BACKEND_ROOT), str(BALANCER_SERVICE_ROOT)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from shared.domain.custom_game_round import winner_slot  # noqa: E402
from src.domain.mix_ranker import HiddenRating, Ranker, RankerSettings  # noqa: E402
from tests.mix_ranker_fakes import in_memory_ranker  # noqa: E402

_VARIANTS = ("reference", "corrected")


class MappingTests(TestCase):
    def test_a_settled_hidden_rating_projects_back_onto_the_open_one(self) -> None:
        """``f(f^-1(R)) = R`` once the uncertainty (and with it the gravity) is gone, past ``rating_max`` too."""
        for settings in (RankerSettings(), RankerSettings(rating_min=500, rating_max=4900, rating_avg=3000)):
            ranker = Ranker(settings)
            above = (settings.rating_max - 100, settings.rating_max + 1000, 3 * settings.rating_max)
            for open_rating in (settings.rating_min + 100, settings.rating_avg, 2000, 3500, *above):
                settled = HiddenRating(ranker.initial(open_rating).mu, 0.0)
                self.assertAlmostEqual(ranker.projection(settled), open_rating, places=6)

    def test_a_newcomer_is_seeded_before_gravity(self) -> None:
        """``initial`` inverts the scale on raw mu; the gravity of a fresh sigma still pulls the projection
        towards the average, above ``rating_max`` as below it."""
        ranker = Ranker()
        for open_rating in (3500, 6000):
            projected = ranker.projection(ranker.initial(open_rating))
            self.assertGreater(projected, ranker.settings.rating_avg)
            self.assertLess(projected, open_rating)

    def test_an_average_newcomer_projects_onto_the_average(self) -> None:
        ranker = Ranker()
        self.assertAlmostEqual(ranker.projection(ranker.initial(2400)), 2400, places=6)

    def test_settings_the_formulas_cannot_run_on_are_rejected(self) -> None:
        for bad in (
            RankerSettings(rating_avg=6000),
            RankerSettings(rating_min=3000, rating_avg=2400),
            RankerSettings(sigma_init=0),
        ):
            with self.assertRaises(ValueError):
                Ranker(bad)


class OpenDeltaTests(TestCase):
    def test_the_open_rating_never_moves_against_the_result(self) -> None:
        """A favoured low-rated winner whose sigma shrinks sees its projection
        drop -- the open rating must still not go down for a win."""
        for variant in _VARIANTS:
            ranker = Ranker(RankerSettings(variant=variant))
            old = HiddenRating(-150.0, 25.0)
            new = HiddenRating(-149.5, 24.4)
            self.assertLess(ranker.projection(new), ranker.projection(old))
            self.assertEqual(ranker.open_delta(800, old, new, outcome=1), 0.0)
            self.assertLessEqual(ranker.open_delta(800, new, old, outcome=-1), 0.0)

    def test_corrected_pull_closes_the_gap_without_crossing_it(self) -> None:
        ranker = Ranker(RankerSettings(variant="corrected"))
        old, new = HiddenRating(40.0, 20.0), HiddenRating(48.0, 19.0)
        for open_rating in (1500, 2400, 2700, 2799, 3600):
            gap = ranker.projection(old) - open_rating
            moved = open_rating + ranker.open_delta(open_rating, old, new, outcome=0)
            # The pull is measured against the hidden rating the match left behind.
            new_gap = ranker.projection(new) - moved
            self.assertLessEqual(abs(new_gap), abs(gap) + 1e-9)
            self.assertGreaterEqual(new_gap * gap, 0.0)

    def test_a_leader_who_keeps_winning_climbs_past_rating_max(self) -> None:
        """No ceiling: a 4900 player beating 4800s every match ends well above ``rating_max`` (5000)."""
        for variant in _VARIANTS:
            ranker = Ranker(RankerSettings(variant=variant))
            hidden, open_rating = ranker.initial(4900), 4900.0
            for _ in range(100):
                field = ranker.initial(4800)
                (new, *_mates), _rivals = ranker.rate([[hidden, *[field] * 4], [field] * 5], winner=1)
                open_rating += ranker.open_delta(open_rating, hidden, new, outcome=1)
                hidden = new
            self.assertGreater(open_rating, ranker.settings.rating_max + 300, variant)


class EffectiveTests(TestCase):
    def test_a_confident_hidden_rating_corrects_and_a_noisy_one_does_not(self) -> None:
        """Same 300-point gap; only the hidden rating's own uncertainty differs."""
        ranker = Ranker(RankerSettings(variant="corrected"))

        def hidden_at(projection: float, sigma: float) -> HiddenRating:
            return HiddenRating(ranker.initial(projection).mu * (1 + 0.5 * sigma / 25.0), sigma)

        confident = ranker.effective(2500, hidden_at(2800, 3.0))
        noisy = ranker.effective(2500, hidden_at(2800, 25.0))
        self.assertGreater(confident, 2750)
        self.assertLess(noisy, 2600)

    def test_no_gap_leaves_the_open_rating(self) -> None:
        for variant in _VARIANTS:
            ranker = Ranker(RankerSettings(variant=variant))
            self.assertAlmostEqual(ranker.effective(2400, ranker.initial(2400)), 2400, places=6)


class RateTests(TestCase):
    def test_the_winners_rise_the_losers_fall_and_a_draw_between_equals_moves_nobody(self) -> None:
        ranker = Ranker()
        even = [[HiddenRating(0.0, 25.0)], [HiddenRating(0.0, 25.0)]]
        (win,), (loss,) = ranker.rate(even, winner=1)
        self.assertGreater(win.mu, 0.0)
        self.assertLess(loss.mu, 0.0)
        (a,), (b,) = ranker.rate(even, winner=None)
        self.assertAlmostEqual(a.mu, 0.0, places=9)
        self.assertAlmostEqual(b.mu, 0.0, places=9)


class HistoryFoldTests(IsolatedAsyncioTestCase):
    if sys.platform == "win32":
        loop_factory = asyncio.SelectorEventLoop

    _MATCHES = (
        # (home seats, away seats, home score, away score); a seat is (member, role, rank)
        ([(1, "tank", 2400), (2, "damage", 2600)], [(3, "tank", 2500), (4, "damage", 2300)], 1, 0),
        ([(1, "tank", 2400), (3, "damage", 2500)], [(2, "tank", 2600), (4, "damage", 2300)], 0, 1),
        ([(1, "tank", 2400), (4, "damage", 2300)], [(2, "tank", 2600), (3, "damage", 2500)], 0, 0),
    )

    def _history_rows(self) -> list[SimpleNamespace]:
        rows = []
        for match_id, (home, away, home_score, away_score) in enumerate(self._MATCHES, start=1):
            for slot, seats, score in ((1, home, home_score), (2, away, away_score)):
                rows.extend(
                    SimpleNamespace(
                        encounter_id=match_id,
                        slot=slot,
                        own_score=float(score),
                        workspace_member_id=member,
                        role=role,
                        role_id={"tank": 1, "damage": 2, "support": 3}[role],
                        rank=rank,
                    )
                    for member, role, rank in seats
                )
        return rows

    async def test_a_rebuild_reproduces_the_book_recording_built(self) -> None:
        """Undo and knob changes rebuild; recording advances in place. The two
        paths must agree or an undo would silently re-rate everyone."""
        service = in_memory_ranker()
        for home, away, home_score, away_score in self._MATCHES:
            winner = winner_slot(1, home_score, away_score)
            await service.rate_match(None, workspace_id=1, discipline="overwatch", teams=[home, away], winner=winner)
        recorded = dict(service.hidden.book)

        service.mix_rounds.rows = self._history_rows()
        matches, ratings = await service.rebuild(None, 1)

        self.assertEqual((matches, ratings), (3, len(recorded)))
        self.assertEqual(set(service.hidden.book), set(recorded))
        for key, (mu, sigma) in recorded.items():
            self.assertAlmostEqual(service.hidden.book[key][0], mu, places=9)
            self.assertAlmostEqual(service.hidden.book[key][1], sigma, places=9)

    async def test_a_seat_without_a_role_counts_for_its_team_but_is_not_stored(self) -> None:
        service = in_memory_ranker()
        service.mix_rounds.rows = [
            SimpleNamespace(
                encounter_id=1, slot=1, own_score=1.0, workspace_member_id=9, role=None, role_id=None, rank=4000
            ),
            SimpleNamespace(
                encounter_id=1, slot=2, own_score=0.0, workspace_member_id=2, role="tank", role_id=1, rank=2400
            ),
            # A one-sided record is skipped rather than rated against nobody.
            SimpleNamespace(
                encounter_id=2, slot=1, own_score=1.0, workspace_member_id=2, role="tank", role_id=1, rank=2400
            ),
        ]
        matches, ratings = await service.rebuild(None, 1)

        self.assertEqual((matches, ratings), (1, 1))
        # Losing to a 4000 costs little; it is the absent seat's strength that says so.
        self.assertLess(service.hidden.book[(2, 1)][0], 0.0)

    async def test_an_open_slot_seat_is_rated_but_not_stored(self) -> None:
        service = in_memory_ranker()
        _ranker, rated = await service.rate_match(
            None,
            workspace_id=1,
            discipline="overwatch",
            teams=[[(1, "tank", 2500), (2, "flex", 2400)], [(3, "tank", 2500), (4, "support", 2400)]],
            winner=1,
        )
        self.assertEqual(len(rated[0]), 2)
        self.assertEqual(sorted(service.hidden.book), [(1, 1), (3, 1), (4, 3)])

    async def test_saving_knobs_rebuilds_only_when_the_hidden_scale_changes(self) -> None:
        service = in_memory_ranker()
        service.mix_rounds.rows = self._history_rows()
        service.configs.row = None
        service.configs.create = _record_create(service.configs)

        rebuilt = await service.save_settings(
            None, workspace_id=1, settings=RankerSettings(variant="reference", gravity=1.0), updated_by=9
        )
        self.assertFalse(rebuilt)
        self.assertEqual(service.hidden.book, {})

        service.configs.update_fields = _record_update()
        rebuilt = await service.save_settings(
            None, workspace_id=1, settings=RankerSettings(sigma_init=20.0), updated_by=9
        )
        self.assertTrue(rebuilt)
        self.assertEqual(len(service.hidden.book), 6)


def _record_create(configs):
    async def create(_session, row):
        configs.row = row
        return row

    return create


def _record_update():
    async def update_fields(_session, row, fields):
        for key, value in fields.items():
            setattr(row, key, value)

    return update_fields
