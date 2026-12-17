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
