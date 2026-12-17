import copy
import unittest

from catanbot.player import Bot
from catanbot.web.demo import DemoRuntime, MAX_ACTIONS
from catanbot.web.server import resolve_checkpoint, sibling_opener


class DemoTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.checkpoint = resolve_checkpoint(None)
        cls.bot = Bot(cls.checkpoint, search="none", opening=None)

    def runtime(self):
        return DemoRuntime(self.checkpoint, sibling_opener(self.checkpoint), lambda *a, **k: self.bot)

    def test_replay_survives_another_server(self):
        a, b = self.runtime(), self.runtime()
        game = a.call('/api/new', {'training': True, 'seed': 42})
        for _ in range(20):
            hint = a.call('/api/coach', {'resume':game['resume'], 'revision':game['revision']})
            old = copy.deepcopy(game['resume'])
            body = dict(resume=old, revision=game['revision'], index=hint['choices'][0]['index'])
            game = a.call('/api/action', body)
            repeated = b.call('/api/action', body)
            self.assertEqual(game['resume'], repeated['resume'])
            self.assertEqual(game['board'], repeated['board'])
            self.assertEqual(game['players'], repeated['players'])
            self.assertEqual(game['coachReviews'], repeated['coachReviews'])
            restored = b.call('/api/state', {'resume':game['resume']})
            for key in ('actions', 'board', 'players', 'turn', 'resume', 'evaluation'):
                self.assertEqual(game[key], restored[key], key)
            self.assertFalse(game['bot']['thinking'])
            self.assertTrue(game['turn']['humanTurn'])
            self.assertIsNone(game['turn']['timer'])

    def test_rejects_invalid_and_oversized_records(self):
        runtime = self.runtime()
        game = runtime.call('/api/new', {'training':True, 'seed':42})
        for override in ({'actions':[-1]}, {'actions':[999]}, {'actions':[True]},
                         {'actions':[0]*(MAX_ACTIONS+1)}, {'seed':-1},
                         {'id':'not-a-game'}, {'version':2}, {'version':True}, {'version':1.0}, {'resigned':'yes'}):
            with self.subTest(override=next(iter(override))):
                record = dict(game['resume'], **override)
                with self.assertRaises(ValueError):
                    runtime.call('/api/state', {'resume':record})
        with self.assertRaises(ValueError):
            runtime.call('/api/new', {'training':False})
        with self.assertRaises(ValueError):
            runtime.call('/api/coach', {'resume':game['resume'], 'revision':123})
        with self.assertRaises(ValueError):
            runtime.call('/api/action', {'resume':game['resume'], 'revision':0, 'index':False})

    def test_hint_and_resignation_round_trip(self):
        runtime = self.runtime()
        game = runtime.call('/api/new', {'training':True, 'seed':42})
        before = copy.deepcopy(game['resume'])
        runtime.call('/api/coach', {'resume':game['resume'], 'revision':0})
        self.assertEqual(game['resume'], before)
        ended = runtime.call('/api/resign', {'resume':game['resume']})
        restored = self.runtime().call('/api/state', {'resume':ended['resume']})
        self.assertEqual(ended['revision'], restored['revision'])
        self.assertTrue(restored['turn']['over'])
        self.assertTrue(restored['turn']['resigned'])
        self.assertEqual(restored['evaluation']['human'], 0.0)
        self.assertEqual(restored['evaluation']['revision'], restored['revision'])
        self.assertFalse(restored['match']['paired'])

    def test_complete_game_through_stateless_requests(self):
        runtime = self.runtime()
        game = runtime.call('/api/new', {'training':True, 'seed':17})
        for _ in range(1000):
            if game['turn']['over']:
                break
            hint = runtime.call('/api/coach', {'resume':game['resume'], 'revision':game['revision']})
            game = runtime.call('/api/action', dict(resume=game['resume'], revision=game['revision'], index=hint['choices'][0]['index']))
        self.assertTrue(game['turn']['over'])
        restored = self.runtime().call('/api/state', {'resume':game['resume']})
        self.assertEqual(game['players'], restored['players'])
        self.assertEqual(game['board'], restored['board'])
        self.assertEqual(game['evaluation'], restored['evaluation'])
        self.assertEqual(game['evaluation']['human'], float(game['turn']['humanWon']))
        # The native engine still offers actions after a winning move. A replay
        # must stop at that first result rather than let END_TURN revive a game.
        with self.assertRaisesRegex(ValueError, 'after the game ended'):
            runtime.call('/api/state', {'resume':dict(game['resume'],
                                                     actions=game['resume']['actions']+[0])})
        with self.assertRaisesRegex(ValueError, 'game is over'):
            runtime.call('/api/action', dict(resume=game['resume'], revision=game['revision'], index=0))
        with self.assertRaisesRegex(ValueError, 'resignation does not match'):
            runtime.call('/api/state', {'resume':dict(game['resume'], resigned=True)})
        # Failed requests release the runtime lock and never change the source save.
        after_rejection = runtime.call('/api/state', {'resume':game['resume']})
        self.assertEqual(after_rejection['resume'], game['resume'])
        self.assertEqual(after_rejection['turn'], game['turn'])
        after_resign = runtime.call('/api/resign', {'resume':game['resume']})
        self.assertEqual(after_resign['resume'], game['resume'])
        self.assertEqual(after_resign['evaluation'], game['evaluation'])

    def test_restore_never_returns_an_oversized_save(self):
        from unittest.mock import patch
        runtime = self.runtime()
        game = runtime.call('/api/new', {'training':True, 'seed':42})
        for _ in range(2):
            hint = runtime.call('/api/coach', {'resume':game['resume'], 'revision':game['revision']})
            game = runtime.call('/api/action', dict(resume=game['resume'], revision=game['revision'],
                                                    index=hint['choices'][0]['index']))
        # Keep the first human settlement and road, before the AI's setup reply.
        # This is legal engine history, but settling it would exceed the save cap.
        record = dict(game['resume'], actions=game['resume']['actions'][:2])
        original = copy.deepcopy(record)
        with patch('catanbot.web.demo.MAX_ACTIONS', 2):
            with self.assertRaisesRegex(ValueError, 'too long'):
                runtime.call('/api/state', {'resume':record})
            self.assertEqual(record, original)
            restarted = runtime.call('/api/new', {'training':True, 'seed':42})
            self.assertEqual(restarted['resume']['actions'], [])

    def test_estimation_failure_does_not_fail_the_game(self):
        from unittest.mock import patch
        runtime = self.runtime()
        with patch.object(self.bot, 'estimate_win', side_effect=RuntimeError('unavailable')):
            with self.assertLogs('catanbot.web.demo', level='WARNING'):
                game = runtime.call('/api/new', {'training':True, 'seed':42})
        self.assertIsNone(game['evaluation'])
        self.assertTrue(game['turn']['humanTurn'])
        self.assertGreater(len(game['actions']), 0)


if __name__ == '__main__':
    unittest.main()
