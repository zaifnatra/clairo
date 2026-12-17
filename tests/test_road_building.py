"""Road Building prompts reflect the physical pieces left in the supply."""
import unittest

import cppanatron as cpp

from catanbot.player import Bot
from catanbot.web.game import BotConfig, GameSession
from catanbot.web.server import resolve_checkpoint


class RoadBuildingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.checkpoint = resolve_checkpoint(None)
        cls.bot = Bot(cls.checkpoint, search="none", opening=None)

    def session_with_roads_left(self, remaining):
        session = GameSession(
            BotConfig(self.checkpoint, "none", None, "cpu", 42,
                      paired=False, training=True),
            existing_bot=self.bot, background_bot=False)
        self.addCleanup(session.close)
        game = session.game
        # Native setup and chance resolution, with no model choice or fake
        # snapshot. Fund ordinary legal roads using the engine's test setter.
        for _ in range(30):
            actions = list(game.playable_actions)
            if (game.current_player_index == 0
                    and any(a.action_type == cpp.ActionType.END_TURN for a in actions)):
                break
            game.execute(actions[0])
        self.assertEqual(game.current_player_index, 0)
        self.assertTrue(game.player(0).has_rolled)
        game.set_resources(0, (19, 19, 0, 0, 0))
        for _ in range(15):
            if game.player(0).roads_available == remaining:
                break
            action = next(a for a in game.playable_actions if a.action_type == cpp.ActionType.BUILD_ROAD)
            game.execute(action)
        self.assertEqual(game.player(0).roads_available, remaining)
        game.set_development_cards(0, (0, 0, 0, 1, 0))
        card = next(a for a in game.playable_actions if a.action_type == cpp.ActionType.PLAY_ROAD_BUILDING)
        session._apply(card, actor="human")
        return session

    def test_one_piece_prompts_for_one_free_road_without_changing_counter(self):
        session = self.session_with_roads_left(1)
        self.assertTrue(session.game.is_road_building)
        self.assertEqual(session.free_roads, 2)
        self.assertEqual(session.snapshot()["turn"]["freeRoads"], 1)
        self.assertEqual(session.free_roads, 2)
        road = next(a for a in session.game.playable_actions if a.action_type == cpp.ActionType.BUILD_ROAD)
        session._apply(road, actor="human")
        self.assertEqual(session.game.player(0).roads_available, 0)
        self.assertFalse(session.game.is_road_building)
        self.assertEqual(session.snapshot()["turn"]["freeRoads"], 0)
        self.assertEqual(session.free_roads, 0)

    def test_two_pieces_keep_two_then_one_free_road(self):
        session = self.session_with_roads_left(2)
        self.assertEqual(session.snapshot()["turn"]["freeRoads"], 2)
        road = next(a for a in session.game.playable_actions if a.action_type == cpp.ActionType.BUILD_ROAD)
        session._apply(road, actor="human")
        self.assertTrue(session.game.is_road_building)
        self.assertEqual(session.free_roads, 1)
        self.assertEqual(session.snapshot()["turn"]["freeRoads"], 1)


if __name__ == "__main__":
    unittest.main()
