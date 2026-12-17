"""Request-scoped practice games for hosts that recycle or scale containers.

The browser owns a bounded, unranked replay record. Only legal engine actions
are replayed; no pickle, model path, or hidden-state blob comes from the client.
The model is the only shared object, protected by a lock during inference.
"""
from __future__ import annotations

import logging
import re
import threading

from .game import BotConfig, GameSession, parse_seed

MAX_ACTIONS = 4096
LOG = logging.getLogger(__name__)


class DemoBusy(RuntimeError):
    pass


class DemoRuntime:
    def __init__(self, checkpoint: str, opener: str | None, bot_factory=None):
        self.checkpoint = checkpoint
        self.opener = opener
        self.bot_factory = bot_factory
        self.bot = None
        self.lock = threading.Lock()

    def _record(self, value: object) -> dict:
        if (not isinstance(value, dict) or type(value.get("version")) is not int
                or value["version"] != 1):
            raise ValueError("unsupported practice save; start a new board")
        seed, actions, game_id = value.get("seed"), value.get("actions"), value.get("id")
        if type(seed) is not int or not 0 <= seed < 2**31:
            raise ValueError("invalid practice seed")
        if not isinstance(game_id, str) or not re.fullmatch(r"[a-f0-9]{32}", game_id):
            raise ValueError("invalid practice game id")
        if (not isinstance(actions, list) or len(actions) > MAX_ACTIONS
                or any(type(i) is not int or not 0 <= i < 1000 for i in actions)):
            raise ValueError("invalid or oversized practice move history")
        if type(value.get("resigned", False)) is not bool:
            raise ValueError("invalid practice result")
        return dict(id=game_id, seed=seed, actions=actions, resigned=value.get("resigned", False))

    def _settle(self, session: GameSession) -> None:
        # Complete the AI's reply before returning; never depend on background
        # work continuing after a serverless HTTP response.
        for _ in range(200):
            if session._engine_over() or session.game.current_player_index == session.human_seat:
                return
            if len(session.action_indices) >= MAX_ACTIONS:
                raise ValueError("this practice game is too long; start a new board")
            action, _ = self.bot.choose(session.game)
            session._apply(action, actor="bot")
        if not session._engine_over() and session.game.current_player_index != session.human_seat:
            raise RuntimeError("the AI turn exceeded the demo limit")

    def _evaluation(self, session: GameSession, snapshot: dict) -> dict | None:
        if snapshot["turn"]["over"]:
            probability = float(bool(snapshot["turn"]["humanWon"]))
        else:
            try:
                probability = self.bot.estimate_win(session.game, session.human_seat)
            except Exception:
                # An optional estimate must not turn a valid move into a failed
                # request. It is computed once, after the AI reply, never during replay.
                LOG.warning("Could not evaluate the practice position", exc_info=True)
                return None
        return dict(human=probability, revision=session.revision, source="Clairo")

    def call(self, path: str, body: dict) -> dict:
        if path == "/api/close":
            return dict(ok=True)
        new = path == "/api/new"
        if new:
            if body.get("training") is not True:
                raise ValueError("this public demo supports practice games only")
            seed = parse_seed(body.get("seed"))
            if not 0 <= seed < 2**31:
                raise ValueError("seed must be between 0 and 2147483647")
            record = None
        else:
            record = self._record(body.get("resume"))
            seed = record["seed"]
            if body.get("game", record["id"]) != record["id"]:
                raise ValueError("the saved game does not match this request")
        if not self.lock.acquire(timeout=5):
            raise DemoBusy("The coach is busy. Please try your move again.")
        session = None
        try:
            if self.bot is None:
                if self.bot_factory is None:
                    from ..player import Bot
                    self.bot_factory = Bot
                self.bot = self.bot_factory(self.checkpoint, search="none", opening=None,
                                            device="cpu", seed=0, opener=self.opener)
            self.bot.seed = seed + (len(record["actions"]) if record else 0)
            cfg = BotConfig(self.checkpoint, "none", None, "cpu", seed,
                            opener=self.opener, paired=False, training=True)
            session = GameSession(cfg, existing_bot=self.bot, think_delay=0, background_bot=False,
                                  game_id=record["id"] if record else None,
                                  restore_actions=record["actions"] if record else None,
                                  restore_resigned=record["resigned"] if record else False)
            if path in ("/api/action", "/api/discard", "/api/coach"):
                revision = body.get("revision")
                if type(revision) is not int or revision != session.revision:
                    raise ValueError("the position changed; refresh the saved game")
            if path == "/api/coach":
                return session.coaching(body["revision"])
            if path == "/api/action":
                if len(session.action_indices) >= MAX_ACTIONS - 200:
                    raise ValueError("this practice game is too long; start a new board")
                index = body.get("index")
                if type(index) is not int:
                    raise ValueError("action index must be an integer")
                session.act(index, revision=body["revision"], expected_type=body.get("expectedType"))
            elif path == "/api/discard":
                if len(session.action_indices) >= MAX_ACTIONS - 200:
                    raise ValueError("this practice game is too long; start a new board")
                resources = body.get("resources")
                if (not isinstance(resources, list) or len(resources) > 100
                        or any(r not in ("wood", "brick", "sheep", "wheat", "ore") for r in resources)):
                    raise ValueError("invalid discard resources")
                session.discard(resources, revision=body["revision"])
            elif path == "/api/resign":
                session.resign()
            elif path not in ("/api/new", "/api/state"):
                raise ValueError("unsupported practice operation")
            self._settle(session)
            result = session.snapshot()
            result["evaluation"] = self._evaluation(session, result)
            result["resume"] = dict(version=1, id=session.id, seed=seed,
                                    actions=list(session.action_indices), resigned=session.resigned)
            return result
        finally:
            if session is not None:
                session.close()
            self.lock.release()
