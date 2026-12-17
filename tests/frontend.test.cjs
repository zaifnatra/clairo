const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../catanbot/web/static/app.js'), 'utf8');
// Isolate request/state behavior without a browser or production test hooks.
const hooks = `
  renderAll = renderTurnPill = renderControls = renderDice = renderHand = renderCoach = () => {};
  globalThis.trainer = { state, api, sendAction, startMatch, renderDiscard, renderTrade, poll, applySnapshot, savedReviews, savedEvents };
`;
assert.ok(app.includes('  boot();'), 'the app bootstrap must remain discoverable');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function snapshot(overrides = {}) {
  return {
    id: 'old-game', revision: 1, config: { seed: 123 },
    turn: { humanTurn: true, over: false, initial: false, discarding: false },
    bot: { thinking: false }, board: { tiles: [], buildings: {}, roads: {}, ports: [] },
    players: [{ isBot: false, color: 'red', resources: [4, 4, 0, 0, 0] }, { isBot: true }],
    actions: [{ index: 3, type: 'END_TURN' }], trades: [], events: [], coachReviews: [],
    ...overrides,
  };
}

function response(value, status = 200) {
  return { ok: status < 400, status, statusText: 'Error', json: async () => value };
}

function fixture(transport) {
  const nodes = new Map(), timers = new Map(), calls = [];
  let timerId = 0;
  const node = selector => {
    if (!nodes.has(selector)) {
      const classes = new Set();
      nodes.set(selector, {
        textContent: '', innerHTML: '', disabled: false, hidden: false, open: false,
        classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c),
          toggle: (c, on) => on ? classes.add(c) : classes.delete(c) },
        setAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; },
      });
    }
    return nodes.get(selector);
  };
  const storage = new Map();
  const context = vm.createContext({
    console, AbortController, location: { pathname: '/train' }, performance: { now: () => 0 },
    document: { querySelector: node, querySelectorAll: () => [] },
    localStorage: { setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) },
    setTimeout: (callback, ms) => { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    fetch: async (url, options) => {
      calls.push({ url, body: options.body && JSON.parse(options.body) });
      return transport(url, options);
    },
  });
  vm.runInContext(app.replace('  boot();', hooks), context);
  context.trainer.state.snap = snapshot();
  return { ...context.trainer, node, calls, storage,
    timeout() { for (const timer of timers.values()) if (timer.ms === 45000) timer.callback(); } };
}

test('duplicate End Turn clicks send one request; vanished actions send none', async () => {
  const reply = deferred();
  const f = fixture(() => reply.promise);
  const pending = f.sendAction(3);
  await f.sendAction(3);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.expectedType, 'END_TURN');
  reply.resolve(response(snapshot({ revision: 2 })));
  await pending;
  assert.equal(f.state.busy, false);
  assert.equal(f.state.snap.revision, 2);
  await f.sendAction(99);
  assert.equal(f.calls.length, 1);
});

test('failed reset preserves the current game and enables a successful retry', async () => {
  let fail = true;
  const f = fixture(() => fail ? Promise.reject(new Error('Offline')) : response(snapshot({ id: 'fresh-game', revision: 0 })));
  const original = f.state.snap;
  original.coachReviews = [{ revision: 1 }];
  f.node('#resetPane').showModal();
  assert.equal(await f.startMatch({ fromReset: true, seed: 123 }), false);
  assert.equal(f.state.snap, original);
  assert.equal(f.node('#resetPane').open, true);
  assert.equal(f.node('#freshBoardBtn').disabled, false);
  assert.match(f.node('#resetError').textContent, /Offline/);
  fail = false;
  assert.equal(await f.startMatch({ fromReset: true, seed: 123 }), true);
  assert.equal(f.calls[1].body.seed, 123);
  assert.equal(f.state.snap.coachReviews.length, 0);
  assert.equal(f.node('#resetPane').open, false);
});

test('discard double clicks are blocked and failed submissions remain retryable', async () => {
  const reply = deferred();
  const f = fixture(() => reply.promise);
  f.state.snap.turn = { humanTurn: true, over: false, discarding: true, remainingDiscards: 1 };
  f.state.discardNeed = 1;
  f.state.discardSelected = { wood: 1 };
  f.node('#discardModal').classList.add('open');
  f.renderDiscard();
  const pending = f.node('#discardBtn').onclick();
  await f.node('#discardBtn').onclick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.node('#discardBtn').disabled, true);
  reply.reject(new Error('Offline'));
  await pending;
  assert.equal(f.state.busy, false);
  assert.equal(f.state.discardSelected.wood, 1);
  assert.equal(f.node('#discardBtn').disabled, false);
});

test('a partial trade failure retains only unfinished trades', async () => {
  const trades = [{ give: 'wood', count: 4, get: [{ resource: 'sheep', index: 1 }] },
    { give: 'brick', count: 4, get: [{ resource: 'ore', index: 2 }] }];
  let requests = 0;
  const f = fixture(() => ++requests === 1
    ? response(snapshot({ revision: 2, trades: [trades[1]] })) : Promise.reject(new Error('Offline')));
  f.state.snap.trades = trades;
  f.state.trade = { gives: ['wood', 'brick'], gets: ['sheep', 'ore'] };
  f.node('#tradeModal').classList.add('open');
  f.renderTrade();
  await f.node('#tradeConfirmBtn').onclick();
  assert.equal(requests, 2);
  assert.equal(f.state.snap.revision, 2);
  assert.equal(f.state.trade.gives.join(','), 'brick');
  assert.equal(f.state.trade.gets.join(','), 'ore');
  assert.equal(f.state.busy, false);
  assert.match(f.node('#toast').textContent, /1 trade completed\. Offline/);
  assert.match(f.node('#tradeBody').innerHTML, /Confirm trade/);
});

test('a stale poll cannot overwrite or restart a newer game', async () => {
  for (const fail of [false, true]) {
    const reply = deferred();
    const f = fixture(() => reply.promise);
    const pending = f.poll();
    const current = snapshot({ id: 'new-game', revision: 0 });
    f.state.snap = current;
    if (fail) reply.resolve(response({ error: 'game gone away' }, 404));
    else reply.resolve(response(snapshot()));
    await pending;
    assert.equal(f.state.snap, current);
    assert.equal(f.calls.length, 1);
  }
});

test('invalid JSON and server errors are exposed as retryable API failures', async () => {
  for (const value of [null, 1, 'html', []]) {
    const f = fixture(() => response(value));
    await assert.rejects(f.api('/api/config'), /invalid response/);
  }
  const broken = fixture(() => ({ ok: true, json: async () => { throw new SyntaxError('bad JSON'); } }));
  await assert.rejects(broken.api('/api/config'), /invalid response/);
  const busy = fixture(() => response({ error: 'Coach busy' }, 503));
  await assert.rejects(busy.api('/api/action', {}), /Coach busy/);
});

test('the API timeout covers stalled headers and stalled response bodies', async () => {
  for (const body of [false, true]) {
    const started = deferred();
    const f = fixture((url, options) => {
      const stalled = () => new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => reject({ name: 'AbortError' }));
        started.resolve();
      });
      return body ? { ok: true, json: stalled } : stalled();
    });
    const pending = f.api('/api/action', {});
    await started.promise;
    f.timeout();
    await assert.rejects(pending, /took too long/);
  }
});


test('older snapshots cannot roll an existing game backward', () => {
  const f = fixture(() => { throw new Error('unexpected request'); });
  const current = f.state.snap;
  f.applySnapshot(snapshot({ revision: 0 }));
  assert.equal(f.state.snap, current);
  assert.throws(() => f.applySnapshot({ id: 'broken' }), /incomplete/);
  assert.equal(f.state.snap, current);
});

test('public replay is saved even if configuration was unavailable', () => {
  const f = fixture(() => { throw new Error('unexpected request'); });
  f.state.configLoaded = false;
  const resume = { version: 1, id: 'old-game', seed: 42, actions: [0, 1] };
  f.applySnapshot(snapshot({ revision: 2, resume }));
  assert.equal(f.state.stateless, true);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.seed, 42);
});

test('malformed saved review rows and events are skipped without losing the game', () => {
  const f = fixture(() => { throw new Error('unexpected request'); });
  const move = { label: 'Road', type: 'BUILD_ROAD', preference: .5 };
  const review = { revision: 0, chosen: move, recommended: move };
  f.state.snap.coachReviews = [null, {}, review];
  f.state.snap.events = [null, {}, { actor: 'human', text: 'Placed road' }];
  f.state.stateless = true;
  const resume = { version: 1, id: 'old-game', seed: 42, actions: [0, 1] };
  f.applySnapshot(snapshot({ revision: 2, resume, coachReviews: [null], events: [null] }));
  assert.equal(f.state.snap.coachReviews.length, 1);
  assert.equal(f.state.snap.coachReviews[0].revision, 0);
  assert.equal(f.state.snap.events.length, 1);
  assert.equal(f.state.snap.events[0].text, 'Placed road');
});
