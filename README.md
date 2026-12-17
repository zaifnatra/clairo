# Clairo Catan Trainer

**[Play the live demo](https://clairo-trainer.vercel.app/train)**

Practice Catan against AI, get hints, and review your moves. No sign-up needed.

Built on **[Clairo by jho925](https://github.com/jho925/clairo)**. The original AI,
trained weights, game engine, and base app are their work. This fork adds the
training interface, hints, decision review, and hosted demo.

## How it works

1. Play a move, or click **Hint** for a suggestion.
2. Clairo's pretrained model ranks the legal moves and plays the opponent.
3. Open **Decisions** and expand a move to compare your choice with Clairo's.
4. Use **Reset** to restart the same map or deal a new board.

```mermaid
flowchart TD
    A[You play in the browser] --> B[Server rebuilds the game]
    B --> C[Clairo model ranks legal moves]
    C --> D[Opponent moves and hints]
    C --> E[Compare your move in Decisions]
    D --> F[Browser saves your game and reviews]
    E --> F
```

The model runs on CPU in a Python/C++ server on Vercel Hobby. No paid AI API or
new model training. Your game and reviews are saved in your browser.

The bar on the left shows Clairo's **estimated chance of winning** for you.
The original model uses both players' resource hands. Dice and hidden cards can
change the outcome. Hint percentages show **move preference**.
The short tips come from game facts and predefined prompts.

## Run it yourself

```sh
docker build -t clairo .
docker run --rm -p 10000:10000 clairo
```

Open http://localhost:10000/train. See [setup and deployment](docs/setup.md) for more.

## Credits

Thanks to **[jho925](https://github.com/jho925)** for making
[Clairo](https://github.com/jho925/clairo) available. Trainer additions by
[zaifnatra](https://github.com/zaifnatra). See [full credits](CREDITS.md).

[GPL-3.0-or-later](LICENSE), inherited from the original project.
