"""Grounded coaching facts. Policy preference is deliberately not a move grade."""
from __future__ import annotations


def describe(action: dict, board: dict) -> tuple[str, str]:
    kind, value = action["type"], action["value"]
    label = action["label"]
    if kind in ("BUILD_SETTLEMENT", "BUILD_CITY"):
        tiles = [t for t in board["tiles"] if value in t["nodes"] and t["resource"]]
        resources = sorted({t["resource"] for t in tiles})
        pips = sum(6 - abs(7 - t["number"]) for t in tiles if t["number"])
        adjacent = ", ".join(f'{t["number"]} {t["resource"]}' for t in tiles)
        label += f" at intersection {value}"
        fact = (f"Touches {adjacent or 'no producing hexes'}: {pips} production pips across "
                f"{len(resources)} resource types. Pips describe standard dice frequency; "
                "this game uses balanced dice and the robber can block production.")
        if kind == "BUILD_CITY":
            fact += " A city doubles this site's production and adds 1 VP."
        else:
            fact += " Compare these resources with your other settlement and your next build."
        return label, fact
    if kind == "BUILD_ROAD":
        return f"{label} {value[0]}–{value[1]}", "A road earns no VP by itself. Check which settlement site it reaches, whether the opponent can block it, and your Longest Road prospects."
    if kind == "MOVE_ROBBER":
        tile = next((t for t in board["tiles"] if t["coord"] == value["coordinate"]), None)
        if tile:
            # Match the UI's axial projection: r increases downward, q rightward.
            land = [t for t in board["tiles"] if t["kind"] == "land"]
            rows = sorted({t["coord"][1] for t in land})
            row = rows.index(tile["coord"][1]) + 1
            across = sorted((t for t in land if t["coord"][1] == tile["coord"][1]),
                            key=lambda t: t["coord"][0])
            column = next(i for i, t in enumerate(across, 1) if t["coord"] == tile["coord"])
            label = f'Move robber to {tile["number"] or "desert"} {tile["resource"] or ""}'.strip()
            label += f" · row {row}, tile {column}"
        return label.strip(), "The robber blocks this hex for both players. Compare the opponent's production you deny with your own production you block."
    facts = {
        "MARITIME_TRADE": "Check what this trade lets you build immediately. A better port rate spends fewer cards; a trade without a follow-up may reduce your options.",
        "BUY_DEVELOPMENT_CARD": "Costs sheep, wheat, and ore. The card is unknown before purchase; most new cards cannot be played until a later turn.",
        "END_TURN": "Compare building now with saving for a city or settlement. A large hand may have to discard when a 7 is rolled.",
        "ROLL": "Rolling is a chance event. Judge the decision using what was known before the dice, not the number that appears.",
        "DISCARD_RESOURCE": "Preserve the cards needed for your next build and consider which resources you can replace easily.",
        "PLAY_KNIGHT_CARD": "A knight moves the robber and contributes to Largest Army. Consider whether moving the robber before rolling restores your production.",
        "PLAY_MONOPOLY": "Track visible resource gains and spending to estimate the opponent's hand before choosing a resource.",
        "PLAY_YEAR_OF_PLENTY": "Pick cards that complete a useful build, after checking whether a bank trade would do the job.",
        "PLAY_ROAD_BUILDING": "Use the two free roads to reach a settlement site or compete for Longest Road.",
    }
    return label, facts.get(kind, "Compare the immediate benefit with the resources and opportunities you give up.")


def analyze(bot, game, board: dict, actions: list[dict], revision: int) -> dict:
    weights = bot.policy_scores(game)
    if len(weights) != len(actions) or not weights:
        raise ValueError("coach could not score the legal actions")
    ranked = []
    for action, weight in zip(actions, weights):
        label, fact = describe(action, board)
        ranked.append(dict(action, label=label, fact=fact, preference=float(weight)))
    ranked.sort(key=lambda row: (-row["preference"], row["index"]))
    for rank, row in enumerate(ranked, 1):
        row["rank"] = rank
    return dict(revision=revision, choices=ranked, forced=len(ranked) == 1,
                source="opening policy" if game.is_initial_build_phase else "board policy")
