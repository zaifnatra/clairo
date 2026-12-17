"""A real long-game replay must survive the fast training engine's cutoff."""
import json
import math
from pathlib import Path
import unittest

import cppanatron as cpp

from catanbot.player import Bot
from catanbot.web.game import BotConfig, GameSession
from catanbot.web.server import resolve_checkpoint


class LongGameTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.checkpoint = resolve_checkpoint(None)
        cls.bot = Bot(cls.checkpoint, search="none", opening=None)
        cls.record = json.loads((Path(__file__).parent / "fixtures/long-game.json").read_text())

    def session(self):
        session = GameSession(
            BotConfig(self.checkpoint, "none", None, "cpu", self.record["seed"],
                      human_seat=0, paired=False, training=True),
            existing_bot=self.bot, background_bot=False, restore_actions=self.record["actions"])
        self.addCleanup(session.close)
        return session

    def test_native_policy_continues_when_training_engine_has_no_moves(self):
        session = self.session()
        game = session.game
        fast = cpp.FastGame(game)
        self.assertEqual(game.num_turns, 400)
        self.assertIsNone(game.winning_color)
        self.assertTrue(fast.over)
        self.assertEqual(list(fast.legal_flat()), [])
        original = game.copy()
        before_seed = self.bot.seed
        scores = self.bot.policy_scores(game)
        self.assertEqual(len(scores), len(game.playable_actions))
        self.assertTrue(all(math.isfinite(s) for s in scores))
        self.assertAlmostEqual(sum(scores), 1)
        self.assertEqual(self.bot.seed, before_seed)
        self.assertTrue(game.search_equivalent(original))
        # Searching a capped FastGame would have no children. Use the same
        # trained actor with the live engine's legal choices instead.
        previous = self.bot.searcher
        self.bot.searcher = object()
        try:
            action, info = self.bot.choose(game)
        finally:
            self.bot.searcher = previous
        self.assertIn(action, game.playable_actions)
        self.assertEqual(info["how"], "network")
        self.assertTrue(math.isfinite(info["win"]))
        self.assertEqual(action, list(game.playable_actions)[scores.index(max(scores))])
        self.assertTrue(game.search_equivalent(original))

    def test_public_human_seat_zero_can_reach_next_bot_turn(self):
        session = self.session()
        for _ in range(100):
            if session.game.current_player_index == 1:
                break
            actions = list(session.game.playable_actions)
            action = next((a for a in actions if a.action_type in
                           (cpp.ActionType.ROLL, cpp.ActionType.END_TURN)), actions[0])
            session._apply(action, actor="human")
        self.assertEqual(session.game.current_player_index, 1)
        self.assertGreaterEqual(session.game.num_turns, 400)
        for _ in range(30):
            if session._engine_over() or session.game.current_player_index == 0:
                break
            action, _ = self.bot.choose(session.game)
            self.assertIn(action, session.game.playable_actions)
            session._apply(action, actor="bot")
        self.assertEqual(session.game.current_player_index, 0)
        self.assertFalse(session._engine_over())
        restored = GameSession(session.config, existing_bot=self.bot, background_bot=False,
                               restore_actions=list(session.action_indices))
        self.addCleanup(restored.close)
        self.assertTrue(restored.game.search_equivalent(session.game))


if __name__ == "__main__":
    unittest.main()
