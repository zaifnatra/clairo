const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../catanbot/web/static/app.js'), 'utf8');
// Isolate request/state behavior without a browser or production test hooks.
const hooks = `
  renderAll = renderTurnPill = renderControls = renderDice = renderHand = renderCoach = () => {};
  globalThis.trainer = { state, api, sendAction, startMatch, renderDiscard, renderTrade, poll, applySnapshot, savedReviews, savedEvents, onBoardKeydown, syncBoardTargetFocus, bind, reviewMoveLabel, reviewFact };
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
  const nodes = new Map(), timers = new Map(), calls = [], listeners = new Map();
  let timerId = 0;
  const node = selector => {
    if (!nodes.has(selector)) {
      const classes = new Set();
      nodes.set(selector, {
        textContent: '', innerHTML: '', disabled: false, hidden: false, open: false,
        classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c),
          toggle: (c, on) => on ? classes.add(c) : classes.delete(c) },
        addEventListener() {}, setAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; },
      });
    }
    return nodes.get(selector);
  };
  const storage = new Map();
  const context = vm.createContext({
    console, AbortController, location: { pathname: '/train' }, performance: { now: () => 0 },
    document: { querySelector: node, querySelectorAll: selector => selector === ".modal" ? [node("#winnerModal")] : [], addEventListener: (name, fn) => listeners.set(name, fn) },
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
  return { ...context.trainer, node, calls, storage, listeners,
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

function boardTarget(node, x = 0, y = 0) {
  return { dataset: { kind: 'node', node: String(node) }, focused: false,
    closest() { return this; }, getBoundingClientRect: () => ({ x, y, width: 4, height: 4 }),
    setAttribute(name, value) { this[name] = value; }, focus() { this.focused = true; } };
}

function boardEvent(target, key, extra = {}) {
  return { target, key, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
}

test('board arrow navigation follows position and keeps a single tab stop', () => {
  const f = fixture(() => response(snapshot()));
  const targets = [boardTarget(1), boardTarget(2, 20, 0), boardTarget(3, 0, 20)];
  f.node('#board').querySelectorAll = () => targets;
  const right = boardEvent(targets[0], 'ArrowRight');
  f.onBoardKeydown(right);
  assert.equal(targets[1].focused, true);
  assert.equal(targets[1].tabindex, '0');
  assert.equal(targets[0].tabindex, '-1');
  assert.equal(targets[2].tabindex, '-1');
  assert.equal(right.prevented, true);
  assert.equal(right.stopped, true);
  f.onBoardKeydown(boardEvent(targets[0], 'ArrowDown'));
  assert.equal(targets[2].focused, true);
  f.onBoardKeydown(boardEvent(targets[2], 'Home'));
  assert.equal(targets[0].focused, true);
});

test('board Enter places one legal move while held Space and busy input are ignored', async () => {
  const reply = deferred();
  const f = fixture(() => reply.promise);
  const target = boardTarget(9);
  f.state.snap.turn.initial = true;
  f.state.snap.actions = [{ index: 5, type: 'BUILD_SETTLEMENT', value: 9 }];
  f.onBoardKeydown(boardEvent(target, ' ', { repeat: true }));
  assert.equal(f.calls.length, 0);
  const enter = boardEvent(target, 'Enter');
  f.onBoardKeydown(enter);
  f.onBoardKeydown(boardEvent(target, 'Enter'));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.expectedType, 'BUILD_SETTLEMENT');
  assert.equal(enter.stopped, true);
  reply.resolve(response(snapshot({ revision: 2 })));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state.busy, false);
});

test('board redraw restores the selected target or follows the next placement phase', () => {
  const f = fixture(() => response(snapshot()));
  const targets = [boardTarget(1), boardTarget(2)];
  const svg = { querySelectorAll: () => targets };
  f.syncBoardTargetFocus(svg, 'node:2', true);
  assert.equal(targets[1].focused, true);
  const road = { ...boardTarget(0), dataset: { kind: 'edge', edge: '1-2' } };
  f.syncBoardTargetFocus({ querySelectorAll: () => [road] }, 'node:2', true);
  assert.equal(road.focused, true);
  assert.equal(road.tabindex, '0');
  f.syncBoardTargetFocus({ querySelectorAll: () => [] }, 'edge:1-2', true);
  assert.equal(f.state.boardFocusPending, true);
});

test('Space on native controls and held keys in text fields never trigger game shortcuts', () => {
  const f = fixture(() => response(snapshot()));
  f.bind();
  const keydown = f.listeners.get('keydown');
  for (const tagName of ['BUTTON', 'A', 'SUMMARY']) {
    const event = boardEvent({ tagName, closest: () => ({}) }, ' ', { code: 'Space' });
    keydown(event);
    assert.equal(event.prevented, undefined);
  }
  const input = boardEvent({ tagName: 'INPUT', closest: () => null }, 'r', { repeat: true });
  keydown(input);
  assert.equal(input.prevented, undefined);
  assert.equal(f.calls.length, 0);
});

test('Play again opens reset choices instead of silently replacing a finished game', () => {
  const f = fixture(() => response(snapshot()));
  f.state.snap.turn.over = true;
  const current = f.state.snap;
  f.node('#winnerModal').classList.add('open');
  f.bind();
  f.node('#rematchBtn').onclick();
  assert.equal(f.node('#winnerModal').classList.contains('open'), false);
  assert.equal(f.node('#resetPane').open, true);
  assert.equal(f.calls.length, 0);
  f.node('#resetCancel').onclick();
  assert.equal(f.node('#resetPane').open, false);
  assert.equal(f.state.snap, current);
});

test('incomplete saved robber details and non-text facts do not crash decision labels', () => {
  const f = fixture(() => response(snapshot()));
  f.state.board = { tiles: [] };
  assert.equal(f.reviewMoveLabel({ type: 'MOVE_ROBBER', label: 'Move robber to 8 wood' }), 'Robber to 8 wood');
  assert.equal(f.reviewMoveLabel(null), 'Move unavailable');
  assert.equal(f.reviewFact({ fact: { unexpected: true } }), '');
  assert.equal(f.reviewFact({ fact: '' }), '');
});
