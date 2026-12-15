# Clairo

**Live practice room:** [clairo-trainer.vercel.app](https://clairo-trainer.vercel.app)

An untimed Catan trainer built on [jho925/clairo](https://github.com/jho925/clairo),
with AI move suggestions, decision reviews, and browser-saved games. No sign-up required.

## Public deployment (Vercel Hobby)

The repository includes a CPU-only Docker image and a Vercel Container configuration.
Container Runtime is a Vercel beta; choose **Container** as the project framework.
Set the Vercel project environment variable **PORT=10000** (the app's exposed port).
Use a personal **Hobby** team; no paid service or model API is required.

The Docker image defaults to `CLAIRO_PUBLIC_DEMO=1`. In this mode:

- `/` opens the practice room with no account required.
- The browser saves a seed and legal move history in local storage. Each request
  reconstructs the position, so games survive container restarts and requests can
  reach different instances. Keep using the same browser to resume a game.
- AI turns complete before the response; no background job or periodic browser
  polling is needed. Model inference is serialized within each instance.
- Only practice endpoints are exposed. Custom checkpoint paths, full search,
  accounts, and match records are disabled. The replay is intentionally unranked
  and editable by its owner; it is not an authoritative competitive game record.
- Journals are stored in the browser and can be downloaded. Clearing browser
  storage clears those saves. No database subscription is needed.

From a Vercel-authenticated terminal:

```sh
vercel deploy --prod --env PORT=10000
```

The public demo is deployed to the `clairo-trainer` project. Deployments currently
use the CLI; GitHub pushes do not automatically publish a new version.

To run the same image locally:

```sh
docker build -t clairo .
docker run --rm -p 10000:10000 clairo
```

Health endpoint: `/api/health`. The Docker build compiles the native engine and
runs the engine and replay tests before creating the final image. Hobby quotas
and container cold starts still apply; this is a portfolio demo.

## Practice room (local trainer prototype)

Open **http://127.0.0.1:8778/train** after starting the server. No account is needed.

- Play untimed 1v1 against Clairo Instant, using the included trained weights.
- Try a move first, or request the model's top three legal ideas. Select an idea to highlight its location on the board; selecting a hint does not play it.
- Get board facts and strategy prompts about production, expansion, trading, and development cards.
- Review each non-forced decision against the model's preference **before** the action and its random outcome. Download the decision journal as JSON.
- Practice is separate from account records. Refresh reconnects while the server still holds the session; restarting the server clears practice games. Download the journal before restarting.

```sh
cd clairo
source .venv/bin/activate
python -m catanbot.web.server --device cpu
```

The setup instructions below install the engine and models on another machine. The local trainer needs no paid API or new model training.

**What the feedback means:** percentages are normalized policy preferences over legal actions, not win probabilities, move accuracy, or a measured loss of value. Hints use the opening policy during setup and the main policy afterward, without search. The written tips are deterministic board facts and strategic prompts, not explanations extracted from the neural network. The engine's normal player observation tracks resource movements in 1v1 and hides the opponent's development-card identities.

**Scope:** this prototype uses Clairo's existing 1v1 rules (15 VP, balanced dice, discard above 9). Four-player coaching, search-based mistake grading, replay/undo, curated puzzles, and progress tracking across games are future work. The original GPL license remains in place.

Run the trainer checks:

```sh
python -m unittest discover -s tests -v
node --check catanbot/web/static/app.js
```

The tests cover legal policy rankings, hint state/RNG preservation, stale requests, pre-action feedback, forced-action filtering, practice isolation from account results, and complete games from both seats.

---

Play 1v1 Catan locally in your browser against **Clairo** — trained purely from self-play with zero human games on a single GPU (~$90).

### Benchmarks (1v1 Colonist.io Ranked Rules — 15 VP)
* **80%** vs. the 2025 Catan World Champion (`20–5`)
* **74%** vs. OversizedPig (`296–104`), #1 on the Colonist.io 1v1 ranked ladder
* **67%** vs. the previous #1 open Catan AI model (`67–33`, 100 strictly paired games)

---

## Play Locally (Mac / Linux / Windows)

Requires **Python 3.11+**, **CMake**, and a **C++20 compiler** (Xcode Command Line Tools on Mac, `build-essential` on Linux).

```bash
git clone https://github.com/zaifnatra/clairo.git
cd clairo
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install torch numpy ./simulator
python -m catanbot.web.server --open
```

This opens the interactive board at **`http://127.0.0.1:8778/`** and automatically uses **Apple Silicon GPU (`mps`)**, **NVIDIA GPU (`cuda`)**, or **CPU**.

### Play Modes
* **Clairo (Full Plan + Reply)** — full benchmark strength (3-ply whole-turn search + 64 gated 5-turn playouts)
* **Clairo Fast (Plan + Reply)** — snappier search for laptops / Apple Silicon
* **Clairo Instant (No Search)** — pure neural network policy, instant on any CPU

---

## Included Weights
* `weights/ema_12000.pt` — 2.0M-parameter main board graph-attention network (`8.0 MB`)
* `weights/ema_opener_12000.pt` — 1.3M-parameter opening placement network (`5.2 MB`)

## License
Engine and runtime licensed under [GPL-3.0](LICENSE).
