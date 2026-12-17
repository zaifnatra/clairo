# Setup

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

Use the Docker image when checking hosted saves locally. The C++ random shuffle
can differ between native macOS and Linux builds, so the same seed can produce a
different board across those environments. Hosted Linux saves use the same engine
and toolchain across deployments.

## Run without Docker

Requires Python 3.11+, CMake, and a C++20 compiler.

```sh
git clone https://github.com/zaifnatra/clairo.git
cd clairo
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install torch numpy ./simulator
python -m catanbot.web.server --public-demo --device cpu
```

Open http://127.0.0.1:8778/train. On Windows, activate the environment with `.venv\Scripts\activate`.

## Checks

```sh
python -m unittest discover -s tests -v
node --check catanbot/web/static/app.js
node --test tests/frontend.test.cjs
```

## Keyboard controls

Tab to a legal board spot, use arrow keys to choose a spot, and press Enter or
Space to place. Outside menus, Space rolls or ends your turn; R/S/C selects a
road, settlement, or city. Escape cancels a selection or closes a menu.

## Model

The bundled main and opening weights come from [jho925/clairo](https://github.com/jho925/clairo).
The public trainer uses the policies directly, without search or additional training.
Written tips are board facts and predefined strategy prompts, not the model's own reasoning.
The original model reads both players' resource hands; its win estimate is uncalibrated.
This version uses Clairo's 1v1 rules: 15 VP, balanced dice, and discarding above 9 cards.
