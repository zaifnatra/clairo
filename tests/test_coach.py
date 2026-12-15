import tempfile
import unittest
from pathlib import Path

from catanbot.player import Bot
from catanbot.web.coach import describe
from catanbot.web.game import BotConfig, GameSession
from catanbot.web.server import AppState, resolve_checkpoint


class CoachTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bot = Bot(resolve_checkpoint(None), search="none", opening=None)

    def session(self, seed=42, training=True, human_seat=0):
        session = GameSession(BotConfig(resolve_checkpoint(None), "none", None, "cpu", seed,
                                        training=training, paired=False, human_seat=human_seat),
                              existing_bot=self.bot, think_delay=0)
        self.addCleanup(session.close)
        return session

    def test_hint_is_legal_normalized_and_does_not_change_state_or_rng(self):
        s = self.session()
        original = s.game.copy()
        seed = self.bot.seed
        result = s.coaching(0)
        self.assertTrue(s.game.search_equivalent(original))
        self.assertEqual(self.bot.seed, seed)
        self.assertEqual(s.revision, 0)
        self.assertAlmostEqual(sum(c["preference"] for c in result["choices"]), 1, places=5)
        self.assertEqual(sorted(c["index"] for c in result["choices"]), list(range(len(s.game.playable_actions))))
        self.assertEqual(self.bot.choose(s.game)[0], s.game.playable_actions[result["choices"][0]["index"]])

    def test_feedback_compares_before_action_and_stale_click_is_ignored(self):
        s = self.session()
        preferred = s.coaching(0)["choices"][0]
        result = s.act(preferred["index"], revision=0)
        self.assertTrue(result["coachReviews"][0]["matched"])
        self.assertEqual(result["coachReviews"][0]["revision"], 0)
        self.assertIsNone(result["turn"]["timer"])
        s.act(preferred["index"], revision=0)
        self.assertEqual(len(s.coach_reviews), 1)
        with self.assertRaisesRegex(ValueError, "position changed"):
            s.coaching(0)

    def test_feedback_without_requesting_hint(self):
        s = self.session()
        worst = s.coaching()["choices"][-1]
        s._coach_cache = None
        result = s.act(worst["index"], revision=0)
        self.assertFalse(result["coachReviews"][0]["matched"])
        self.assertEqual(result["coachReviews"][0]["chosen"]["index"], worst["index"])

    def test_coaching_restricted_to_live_practice_turn(self):
        s = self.session(training=False)
        self.assertIsNotNone(s.snapshot()["turn"]["timer"])
        with self.assertRaisesRegex(ValueError, "practice"):
            s.coaching()
        s = self.session(human_seat=1)
        with self.assertRaisesRegex(ValueError, "your turn"):
            s.coaching()
        s = self.session()
        s.close()
        with self.assertRaises(ValueError):
            s.coaching()

    def test_practice_creates_no_ranked_result(self):
        with tempfile.TemporaryDirectory() as folder:
            app = AppState(db_path=Path(folder) / "test.sqlite3", bot_factory=lambda *a, **k: self.bot)
            try:
                user, _ = app.store.register("learner", "test-password-123")
                s = app.new({"training": True}, user=user)
                self.assertIsNone(s.user_id)
                self.assertIsNone(s.match_id)
                s.resign()
                stats = app.store.user_stats(user["id"])
                self.assertEqual(stats["games"]["wins"], 0)
                self.assertEqual(stats["games"]["losses"], 0)
                self.assertIsNone(app.active_for_user(user))
            finally:
                app.close()

    def test_production_facts(self):
        board = {"tiles": [dict(nodes=[1], number=n, resource=r) for n, r in [(6, "wheat"), (8, "ore"), (3, "wood")]]}
        label, fact = describe(dict(type="BUILD_SETTLEMENT", value=1, label="Place settlement"), board)
        self.assertIn("12 production pips across 3 resource types", fact)
        self.assertIn("intersection 1", label)

    def test_duplicate_robber_tiles_have_distinct_locations(self):
        board = {"tiles": [dict(coord=c, kind="land", number=8, resource="wood")
                           for c in ([0, -2, 2], [1, -2, 1], [-1, 2, -1])]}
        def label(coord):
            return describe(dict(type="MOVE_ROBBER", value={"coordinate":coord},
                                 label="Moved robber"), board)[0]
        self.assertEqual(label([0, -2, 2]), "Move robber to 8 wood · row 1, tile 1")
        self.assertEqual(label([1, -2, 1]), "Move robber to 8 wood · row 1, tile 2")
        self.assertEqual(label([-1, 2, -1]), "Move robber to 8 wood · row 2, tile 1")

    def test_complete_game_scores_both_seats_and_skips_forced_actions(self):
        for seat in (0, 1):
            s = self.session(seed=17, human_seat=seat)
            expected_reviews = 0
            seen = set()
            for _ in range(1500):
                if s.game.winning_color is not None:
                    break
                actions = list(s.game.playable_actions)
                human = s.game.current_player_index == seat
                if human:
                    analysis = s.coaching()
                    chosen = analysis["choices"][0]
                    action = actions[chosen["index"]]
                    seen.add(chosen["type"])
                    expected_reviews += len(actions) > 1
                else:
                    action, _ = self.bot.choose(s.game)
                with s.lock:
                    s._apply(action, actor="human" if human else "bot")
            self.assertIsNotNone(s.game.winning_color)
            self.assertEqual(len(s.coach_reviews), expected_reviews)
            self.assertIn("ROLL", seen)
            self.assertIn("BUILD_CITY", seen)
            self.assertIsNone(s.snapshot()["turn"]["timer"])


if __name__ == "__main__":
    unittest.main()
