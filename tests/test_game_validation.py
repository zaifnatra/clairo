"""Rejected requests preserve a game, and hidden cards stay hidden."""
import copy
import unittest

import cppanatron as cpp

from catanbot.player import Bot
from catanbot.web.game import BotConfig, GameSession, parse_seed
from catanbot.web.server import resolve_checkpoint


class GameValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.checkpoint = resolve_checkpoint(None)
        cls.bot = Bot(cls.checkpoint, search="none", opening=None)

    def session(self):
        session = GameSession(BotConfig(self.checkpoint, "none", None, "cpu", 17,
                                       training=True, paired=False),
                              existing_bot=self.bot, background_bot=False, think_delay=0)
        self.addCleanup(session.close)
        return session

    def discarding_session(self):
        session = self.session()
        # Complete setup and roll/end without spending cards. Balanced dice
        # eventually require the human to discard an accumulated hand.
        for _ in range(1200):
            if session.game.current_player_index == 0 and session.game.is_discarding:
                return session
            self.assertFalse(session._engine_over())
            actions = list(session.game.playable_actions)
            action = next((a for a in actions if a.action_type == cpp.ActionType.END_TURN), actions[0])
            session._apply(action, actor="human" if session.game.current_player_index == 0 else "bot")
        self.fail("fixture did not reach the human's discard prompt")

    def test_seed_rejects_non_integer_json_values(self):
        for value in (True, False, 1.5, [], {}, [42]):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "integer"):
                parse_seed(value)
        self.assertEqual(parse_seed(42), 42)
        self.assertEqual(parse_seed("42"), 42)
        self.assertGreaterEqual(parse_seed(None), 1)

    def test_opponent_hidden_victory_points_are_not_serialized(self):
        session = self.session()
        own, opponent = session.snapshot()["players"]
        self.assertIsInstance(own["actualVp"], int)
        self.assertIsNone(opponent["actualVp"])
        self.assertIsNone(opponent["devCards"])
        self.assertEqual(opponent["vp"], opponent["publicVp"])
        opponent = session.resign()["players"][1]
        self.assertIsInstance(opponent["actualVp"], int)

    def test_invalid_discard_batch_does_not_partially_apply(self):
        session = self.discarding_session()
        before = session.game.copy()
        original = copy.deepcopy(session.snapshot())
        needed = int(session.game.remaining_discards(0))
        for resources in (["wood", "wheat"] + ["brick"] * (needed - 2),
                          ["wood"] * (needed - 1), ["wood"] * (needed + 1),
                          ["wood"] * (needed - 1) + [None]):
            with self.subTest(resources=resources), self.assertRaises(ValueError):
                session.discard(resources, revision=session.revision)
            self.assertTrue(session.game.search_equivalent(before))
            self.assertEqual(session.snapshot(), original)

    def test_valid_discard_batch_applies_exactly_the_required_cards(self):
        session = self.discarding_session()
        names = ("wood", "brick", "sheep", "wheat", "ore")
        before = list(session.game.player(0).resources)
        needed = int(session.game.remaining_discards(0))
        choices = [name for name, count in zip(names, before) for _ in range(count)][:needed]
        revision = session.revision
        session.discard(choices, revision=revision)
        self.assertEqual(session.revision, revision + needed)
        self.assertEqual(list(session.game.player(0).resources),
                         [count - choices.count(name) for name, count in zip(names, before)])
        self.assertEqual(int(session.game.remaining_discards(0)), 0)


if __name__ == "__main__":
    unittest.main()
