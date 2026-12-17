import math
import unittest

import cppanatron as cpp

from catanbot.player import Bot
from catanbot.web.game import RULES
from catanbot.web.server import resolve_checkpoint


class EvaluationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bot = Bot(resolve_checkpoint(None), search="none", opening=None)

    def test_estimate_uses_current_seat_view_without_changing_game_or_rng(self):
        game = cpp.Game(2, seed=42, **RULES)
        original = game.copy()
        before_seed = self.bot.seed
        expected = self.bot._network(cpp.FastGame(game, 0))[1]
        for seat in (0, 1):
            estimate = self.bot.estimate_win(game, seat)
            self.assertTrue(math.isfinite(estimate))
            self.assertGreaterEqual(estimate, 0)
            self.assertLessEqual(estimate, 1)
            self.assertAlmostEqual(estimate, self.bot.estimate_win(game, seat), places=6)
        self.assertAlmostEqual(expected, self.bot.estimate_win(game, game.current_player_index), places=6)
        self.assertEqual(self.bot.seed, before_seed)
        self.assertTrue(game.search_equivalent(original))

    def test_rejects_invalid_seat(self):
        game = cpp.Game(2, seed=42, **RULES)
        for seat in (-1, 2, True, None, "0"):
            with self.subTest(seat=seat), self.assertRaises(ValueError):
                self.bot.estimate_win(game, seat)


if __name__ == "__main__":
    unittest.main()
