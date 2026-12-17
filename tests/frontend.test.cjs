const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../catanbot/web/static/app.js'), 'utf8');
// Isolate request/state behavior without a browser or production test hooks.
const hooks = `
  renderAll = renderTurnPill = renderControls = renderDice = renderHand = renderCoach = renderEvaluation = () => {};
  globalThis.trainer = { state, openYearOfPlenty, renderYearOfPlenty, openMonopoly, requestHint, api, sendAction, startMatch, renderDiscard, renderTrade, poll, applySnapshot, savedReviews, savedEvents, onBoardKeydown, syncBoardTargetFocus, bind, reviewMoveLabel, reviewFact, openLegacyModal, closeLegacyModal, handleModalKeyboard, capturePickerFocus, restorePickerFocus, canDiscardCard, openDiscard, resumeOrStartMatch, playNextLeg, resignGame, refreshInteractivePanels, validPracticeReplay, initializePracticeGame, restorePracticeGame, openDecisionReview, downloadDecisionReview, renderLog, onBoardClick, nearbyPlacementTarget };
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

function fixture(transport, { realHand = false, realControls = false, realCoach = false, realHint = false, legacy = false, storageWritesFail = false, storageReadsFail = false, coarsePointer = false } = {}) {
  const nodes = new Map(), timers = new Map(), calls = [], listeners = new Map(), blobs = [];
  let timerId = 0;
  const document = { activeElement: null };
  const node = selector => {
    if (!nodes.has(selector)) {
      const classes = new Set();
      nodes.set(selector, {
        id: selector.startsWith('#') ? selector.slice(1) : '',
        textContent: '', htmlText: '', htmlWrites: 0,
        get innerHTML() { return this.htmlText; }, set innerHTML(value) { this.htmlText = value; this.htmlWrites += 1; }, disabled: false, hidden: false, open: false,
        tabIndex: 0, isConnected: true, children: [], attributes: new Map(), events: new Map(),
        focus() { document.activeElement = this; },
        contains(element) { return element === this || this.children.some(child => child === element || child.contains(element)); },
        querySelectorAll() { return this.children; }, querySelector() { return null; },
        getClientRects() { return this.hidden || this.classList.contains('hidden') ? [] : [{}]; },
        hasAttribute(name) { return this.attributes.has(name); }, getAttribute(name) { return this.attributes.get(name); },
        classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c),
          toggle: (c, on) => on ? classes.add(c) : classes.delete(c) },
        addEventListener(name, fn) { this.events.set(name, fn); },
        setAttribute(name, value) { this.attributes.set(name, value); },
        showModal() { this.open = true; }, close() { this.open = false; this.events.get("close")?.(); },
      });
    }
    return nodes.get(selector);
  };
  const storage = new Map();
  const context = vm.createContext({
    console, AbortController, Blob, URL: { createObjectURL(blob) { blobs.push(blob); return "blob:test"; }, revokeObjectURL() {} }, location: { pathname: legacy ? '/' : '/train' }, window: { confirm: () => true, matchMedia: () => ({matches: coarsePointer}) }, performance: { now: () => 0 },
    document: Object.assign(document, { createElement: () => ({click() {}}), querySelector: node,
      querySelectorAll: selector => selector === ".modal" ? [node("#winnerModal")]
        : selector === ".modal.open" ? [...nodes.values()].filter(element => element.id.endsWith("Modal") && element.classList.contains("open")) : [],
      addEventListener: (name, fn) => listeners.set(name, fn) }),
    localStorage: { setItem: (key, value) => { if (storageWritesFail) throw new Error('Storage blocked'); storage.set(key, value); }, getItem: key => { if (storageReadsFail) throw new Error('Storage blocked'); return storage.get(key); } },
    setTimeout: (callback, ms) => { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    fetch: async (url, options) => {
      calls.push({ url, body: options.body && JSON.parse(options.body) });
      return transport(url, options);
    },
  });
  let selectedHooks = realHand ? hooks.replace(
    'renderAll = renderTurnPill = renderControls = renderDice = renderHand = renderCoach = renderEvaluation = () => {};',
    'renderTurnPill = renderControls = renderDice = renderCoach = renderEvaluation = showLoadingBoard = () => {}; renderAll = () => renderHand();'
  ) : hooks;
  if (realCoach) selectedHooks = 'const savedRenderCoach = renderCoach;\n' + selectedHooks + '\nrenderCoach = savedRenderCoach;';
  if (realHint) selectedHooks += '\nrenderBoard = () => { globalThis.boardRenderCount = (globalThis.boardRenderCount || 0) + 1; };';
  if (realControls) selectedHooks = 'const savedRenderControls = renderControls;\n' + selectedHooks + '\nrenderControls = savedRenderControls;';
  vm.runInContext(app.replace('  boot();', selectedHooks), context);
  context.trainer.state.snap = snapshot();
  if (realCoach) context.document.body = node('#body');
  return { ...context.trainer, node, calls, storage, listeners, document, blobs,
    boardRenders: () => context.boardRenderCount || 0,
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
  assert.equal(f.document.activeElement, f.node('#restartBoardBtn'));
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
  const resume = { version: 1, id: 'a'.repeat(32), seed: 42, actions: [0, 1] };
  f.applySnapshot(snapshot({ id: resume.id, revision: 2, resume }));
  assert.equal(f.state.stateless, true);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.seed, 42);
  assert.equal(f.node('#trainingLink').textContent, 'Source code');
  assert.equal(f.node('#trainingLink').href, 'https://github.com/zaifnatra/clairo');
  assert.equal(f.node('#trainingLink').target, '_blank');
  assert.equal(f.node('#trainingLink').rel, 'noopener');
});

test('malformed saved review rows and events are skipped without losing the game', () => {
  const f = fixture(() => { throw new Error('unexpected request'); });
  const move = { label: 'Road', type: 'BUILD_ROAD', preference: .5, rank: 1 };
  const review = { revision: 0, turn: 1, matched: true, chosen: move, recommended: move };
  f.state.snap.id = 'a'.repeat(32);
  f.state.snap.coachReviews = [null, {}, review];
  f.state.snap.events = [null, {}, { actor: 'human', text: 'Placed road' }];
  f.state.stateless = true;
  const resume = { version: 1, id: 'a'.repeat(32), seed: 42, actions: [0, 1] };
  f.applySnapshot(snapshot({ id: resume.id, revision: 2, resume, coachReviews: [null], events: [null] }));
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


test('winner dialog takes focus and traps Tab without background controls', () => {
  const f = fixture(() => response(snapshot()));
  const modal = f.node('#winnerModal');
  const first = f.node('#rematchBtn'), last = f.node('#practiceReviewBtn');
  modal.children = [first, last];
  f.node('#newGameBtn').focus();
  f.openLegacyModal('winnerModal');
  assert.equal(f.document.activeElement, first);
  last.focus();
  const tab = boardEvent(last, 'Tab');
  assert.equal(f.handleModalKeyboard(tab), true);
  assert.equal(tab.prevented, true);
  assert.equal(f.document.activeElement, first);
  const back = boardEvent(first, 'Tab', { shiftKey: true });
  f.handleModalKeyboard(back);
  assert.equal(f.document.activeElement, last);
  f.closeLegacyModal(modal);
  assert.equal(f.document.activeElement, f.node('#newGameBtn'));
});

test('Escape closes a picker from a text field and restores its opener', () => {
  const f = fixture(() => response(snapshot()));
  const modal = f.node('#tradeModal'), input = f.node('#tradeInput');
  modal.children = [input];
  f.bind();
  f.node('#tradeBtn').focus();
  f.openLegacyModal('tradeModal');
  const event = boardEvent({ tagName: 'INPUT' }, 'Escape');
  f.listeners.get('keydown')(event);
  assert.equal(event.prevented, true);
  assert.equal(modal.classList.contains('open'), false);
  assert.equal(f.document.activeElement, f.node('#tradeBtn'));
});

test('reset Cancel after Play again focuses the visible Reset control', () => {
  const f = fixture(() => response(snapshot()));
  f.bind();
  f.state.snap.turn.over = true;
  const rematch = f.node('#rematchBtn');
  f.node('#winnerModal').classList.add('open');
  rematch.focus();
  rematch.onclick();
  rematch.hidden = true; // The winning overlay is no longer visible.
  f.node('#resetCancel').onclick();
  assert.equal(f.document.activeElement, f.node('#newGameBtn'));
});

test('rerendered picker preserves a choice or advances to enabled confirmation', () => {
  const f = fixture(() => response(snapshot()));
  const container = f.node('#pickerChoices'), original = f.node('#original');
  original.id = '';
  original.setAttribute('data-yop-add', 'wood');
  container.children = [original];
  original.focus();
  const selector = f.capturePickerFocus(container);
  assert.equal(selector, '[data-yop-add="wood"]');
  const replacement = f.node('#replacement'), confirm = f.node('#yopConfirmBtn');
  container.children = [replacement, confirm];
  container.querySelector = value => value === selector ? replacement : value === '#yopConfirmBtn' ? confirm : null;
  f.restorePickerFocus(container, selector, '#yopConfirmBtn');
  assert.equal(f.document.activeElement, replacement);
  replacement.disabled = true;
  f.restorePickerFocus(container, selector, '#yopConfirmBtn');
  assert.equal(f.document.activeElement, confirm);
});

test('discard choices expose keyboard controls and pending choices cannot activate', () => {
  const f = fixture(() => response(snapshot()));
  f.state.snap.turn = { humanTurn: true, discarding: true, remainingDiscards: 1 };
  f.renderDiscard(true);
  assert.match(f.node('#discardCards').innerHTML, /<button type="button" class="discard-card-add" data-discard-card="wood"/);
  const card = f.node('#woodCard');
  card.setAttribute('aria-disabled', 'false');
  assert.equal(f.canDiscardCard(card), true);
  f.state.busy = true;
  assert.equal(f.canDiscardCard(card), false);
  f.state.busy = false;
  card.setAttribute('aria-disabled', 'true');
  assert.equal(f.canDiscardCard(card), false);
});


test('opening Record from a winner replaces the older overlay', () => {
  const f = fixture(() => response(snapshot()));
  f.openLegacyModal('winnerModal');
  f.openLegacyModal('statsModal');
  assert.equal(f.node('#winnerModal').classList.contains('open'), false);
  assert.equal(f.node('#statsModal').classList.contains('open'), true);
});


test('Year of Plenty resolves selected resources after action indices change', async () => {
  for (const actions of [
    [{ index: 3, type: 'END_TURN' }],
    [{ index: 3, type: 'PLAY_YEAR_OF_PLENTY', value: ['ore', 'ore'] }],
    [{ index: 3, type: 'END_TURN' }, { index: 7, type: 'PLAY_YEAR_OF_PLENTY', value: ['brick', 'wood'] }],
  ]) {
    const f = fixture(() => response(snapshot({ revision: 3 })), { legacy: true });
    f.state.snap.actions = [{ index: 3, type: 'PLAY_YEAR_OF_PLENTY', value: ['wood', 'brick'] }];
    f.openYearOfPlenty();
    f.state.picker.picked = ['wood', 'brick'];
    f.renderYearOfPlenty();
    f.applySnapshot(snapshot({ revision: 2, actions }));
    f.node('#yopConfirmBtn').onclick();
    await new Promise(resolve => setImmediate(resolve));
    const legal = actions.some(action => action.index === 7);
    assert.equal(f.calls.length, legal ? 1 : 0);
    if (legal) {
      assert.equal(f.calls[0].body.index, 7);
      assert.equal(f.calls[0].body.expectedType, 'PLAY_YEAR_OF_PLENTY');
    } else {
      assert.match(f.node('#toast').textContent, /no longer available/);
      assert.equal(f.node('#pickerModal').classList.contains('open'), actions[0].type === 'PLAY_YEAR_OF_PLENTY');
      if (actions[0].type === 'PLAY_YEAR_OF_PLENTY') assert.equal(f.state.picker.picked.length, 0);
    }
  }
});

test('Monopoly resolves the selected resource instead of a stale action index', async () => {
  for (const actions of [
    [{ index: 3, type: 'END_TURN' }],
    [{ index: 3, type: 'PLAY_MONOPOLY', value: 'ore' }],
    [{ index: 3, type: 'END_TURN' }, { index: 7, type: 'PLAY_MONOPOLY', value: 'wood' }],
  ]) {
    const f = fixture(() => response(snapshot({ revision: 3 })), { legacy: true });
    const card = f.node('#monopolyWood');
    card.dataset = { monopolyResource: 'wood' };
    const selectAll = f.document.querySelectorAll;
    f.document.querySelectorAll = selector => selector === '#pickerChoices [data-monopoly-resource]' ? [card] : selectAll(selector);
    f.state.snap.actions = [{ index: 3, type: 'PLAY_MONOPOLY', value: 'wood' }];
    f.openMonopoly();
    f.applySnapshot(snapshot({ revision: 2, actions }));
    card.onclick();
    await new Promise(resolve => setImmediate(resolve));
    const legal = actions.some(action => action.index === 7);
    assert.equal(f.calls.length, legal ? 1 : 0);
    if (legal) {
      assert.equal(f.calls[0].body.index, 7);
      assert.equal(f.calls[0].body.expectedType, 'PLAY_MONOPOLY');
    } else {
      assert.match(f.node('#toast').textContent, /no longer available/);
      assert.equal(f.node('#pickerModal').classList.contains('open'), actions[0].type === 'PLAY_MONOPOLY');
    }
  }
});

test('pending development picker clicks preserve the dialog and send no action', () => {
  const f = fixture(() => { throw new Error('Unexpected request'); });
  f.state.snap.actions = [{ index: 3, type: 'PLAY_YEAR_OF_PLENTY', value: ['wood'] }];
  f.openYearOfPlenty();
  f.state.picker.picked = ['wood'];
  f.renderYearOfPlenty();
  for (const status of ['busy', 'starting']) {
    f.state.busy = status === 'busy';
    f.state.starting = status === 'starting';
    f.node('#yopConfirmBtn').onclick();
    assert.equal(f.node('#pickerModal').classList.contains('open'), true);
    assert.equal(f.calls.length, 0);
  }
});

test('tradable hand cards expose native keyboard controls and preserve resource preselection', () => {
  const f = fixture(() => { throw new Error('Unexpected request'); }, { realHand: true });
  f.state.snap.trades = [{ give: 'wood', count: 4, get: [{ resource: 'sheep', index: 4 }] }];
  const card = f.node('#woodHandCard');
  card.dataset = { handTrade: 'wood' };
  card.tagName = 'BUTTON';
  card.closest = () => card;
  const selectAll = f.document.querySelectorAll;
  f.document.querySelectorAll = selector => selector === '[data-hand-trade]' ? [card] : selectAll(selector);
  f.bind();
  f.refreshInteractivePanels();
  const hand = f.node('#handPanel').innerHTML;
  assert.match(hand, /<button class="resource-card[^>]*type="button" data-hand-trade="wood" aria-label="Trade Wood, 4 available" aria-haspopup="dialog" aria-controls="tradeModal"/);
  assert.match(hand, /<div class="resource-card[^>]*title="Brick: 4"/);
  const space = boardEvent(card, ' ', { code: 'Space' });
  f.listeners.get('keydown')(space);
  assert.equal(space.prevented, undefined);
  assert.equal(f.calls.length, 0); // The browser's native click handles Space, not End Turn.
  card.focus();
  card.onclick();
  assert.equal(f.node('#tradeModal').classList.contains('open'), true);
  assert.deepEqual(Array.from(f.state.trade.gives), ['wood']);
});

test('unavailable hand cards stay inert while loading or after the game ends', () => {
  const f = fixture(() => { throw new Error('Unexpected request'); }, { realHand: true });
  f.state.snap.trades = [{ give: 'wood' }];
  for (const status of ['busy', 'starting', 'over']) {
    f.state.busy = status === 'busy';
    f.state.starting = status === 'starting';
    f.state.snap.turn.over = status === 'over';
    f.refreshInteractivePanels();
    const hand = f.node('#handPanel').innerHTML;
    assert.doesNotMatch(hand, /data-hand-trade/);
    assert.doesNotMatch(hand, /<button class="resource-card/);
  }
});

test('reset failure and successful midgame start restore real hand interactions', async () => {
  const playableGame = () => snapshot({
    actions: [{ index: 3, type: 'PLAY_YEAR_OF_PLENTY', value: ['wood', 'wood'] }],
    players: [{ isBot: false, color: 'red', resources: [8, 0, 0, 0, 0], devCards: [0, 2, 0, 0, 0] }, { isBot: true }],
    trades: [{ give: 'wood', count: 4, get: [{ resource: 'sheep', index: 4 }] }],
  });
  for (const fails of [true, false]) {
    const reply = deferred();
    const f = fixture(() => reply.promise, { realHand: true });
    f.state.snap = playableGame();
    f.node('#resetPane').showModal();
    const reset = f.startMatch({ fromReset: true, seed: 123 });
    assert.equal(f.state.starting, true);
    if (fails) reply.reject(new Error('Offline'));
    else reply.resolve(response({ ...playableGame(), id: 'new-game' }));
    assert.equal(await reset, !fails);
    assert.equal(f.state.starting, false);
    const hand = f.node('#handPanel').innerHTML;
    assert.match(hand, /data-hand-dev="PLAY_YEAR_OF_PLENTY"/);
    assert.match(hand, /<span class="dev-mini-count">2<\/span>/);
    assert.match(hand, /data-hand-trade="wood"/);
    assert.match(hand, /<span class="rc-count">8<\/span>/);
    assert.doesNotMatch(hand, /class="dev-mini-card"\s+disabled/);
    assert.equal(f.node('#resetPane').open, fails);
  }
});


test('legacy resume and next leg clear loading before restoring playable hand choices', async () => {
  const game = () => snapshot({
    actions: [{ index: 3, type: 'PLAY_MONOPOLY', value: 'wood' }],
    players: [{ isBot: false, color: 'red', resources: [4, 0, 0, 0, 0], devCards: [0, 0, 1, 0, 0] }, { isBot: true }],
    trades: [{ give: 'wood', count: 4, get: [{ resource: 'sheep', index: 4 }] }],
  });
  for (const route of ['resume', 'next-leg']) {
    for (const fails of [false, true]) {
      const f = fixture(url => {
        if (fails && url !== '/api/new') throw new Error('Offline');
        return response(url === '/api/active' ? { game: { ...game(), id: 'resumed-game' } } : { ...game(), id: 'next-game' });
      }, { realHand: true, legacy: true });
      f.state.user = { username: 'player' };
      f.state.snap = game();
      if (route === 'resume') await f.resumeOrStartMatch();
      else await f.playNextLeg({ game: 'old-game' });
      assert.equal(f.state.starting, false);
      assert.equal(f.state.busy, false);
      assert.match(f.node('#handPanel').innerHTML, /data-hand-dev="PLAY_MONOPOLY"/);
      assert.match(f.node('#handPanel').innerHTML, /data-hand-trade="wood"/);
      assert.equal(f.node('#newGameBtn').disabled, false);
      if (route === 'next-leg') assert.equal(f.node('#nextLegBtn').disabled, false);
    }
  }
});

test('failed resignation restores the preserved hand after its busy state clears', async () => {
  const f = fixture(() => { throw new Error('Offline'); }, { realHand: true });
  f.state.snap.players[0].devCards = [1, 0, 0, 0, 0];
  f.state.snap.actions = [{ index: 3, type: 'PLAY_KNIGHT_CARD' }];
  const original = f.state.snap;
  await f.resignGame();
  assert.equal(f.state.busy, false);
  assert.equal(f.state.snap, original);
  assert.match(f.node('#handPanel').innerHTML, /data-hand-dev="PLAY_KNIGHT_CARD"/);
  assert.equal(f.node('#newGameBtn').disabled, false);
});


test('discard can be dismissed and reopened from the dock without losing selection', () => {
  const f = fixture(() => response(snapshot()), { realHand: true, realControls: true });
  f.bind();
  f.state.snap.turn = { humanTurn: true, discarding: true, remainingDiscards: 2 };
  f.state.discardNeed = 2;
  f.state.discardSelected = { wood: 1 };
  const modal = f.node('#discardModal'), choice = f.node('#discardChoice');
  modal.children = [choice];
  f.refreshInteractivePanels();
  assert.match(f.node('#controlsPanel').innerHTML, /id="openDiscard"/);
  f.openDiscard();
  assert.equal(f.document.activeElement, choice);
  const event = boardEvent(choice, 'Escape');
  f.listeners.get('keydown')(event);
  assert.equal(event.prevented, true);
  assert.equal(modal.classList.contains('open'), false);
  f.node('#openDiscard').focus();
  f.node('#openDiscard').onclick();
  assert.equal(modal.classList.contains('open'), true);
  assert.equal(f.state.discardSelected.wood, 1);
  assert.equal(f.document.activeElement, choice);
  assert.match(f.node('#discardCount').textContent, /1 \/ 2 selected/);
});


test('a dev action redraw restores keyboard focus to an enabled dock control', async () => {
  const reply = deferred();
  const f = fixture(() => reply.promise);
  const hand = f.node('#handPanel'), card = f.node('#devCard'), end = f.node('#endTurn');
  card.id = '';
  card.setAttribute('data-hand-dev', 'PLAY_KNIGHT_CARD');
  hand.children = [card];
  f.node('#controlsPanel').children = [end];
  f.state.snap.actions = [{ index: 3, type: 'PLAY_KNIGHT_CARD' }];
  card.focus();
  const pending = f.sendAction(3);
  card.isConnected = false;
  hand.children = [];
  reply.resolve(response(snapshot({ revision: 2 })));
  await pending;
  assert.equal(f.document.activeElement, end);
});


test('trade opened with body focus closes onto a visible dock button', () => {
  const f = fixture(() => response(snapshot()));
  f.document.body = f.node('#body');
  f.document.body.focus();
  const modal = f.node('#tradeModal'), close = f.node('#tradeClose');
  modal.children = [close];
  f.openLegacyModal('tradeModal');
  f.closeLegacyModal(modal);
  assert.equal(f.document.activeElement, f.node('#tradeBtn'));
});


test('completing discard additions focuses Confirm while edits preserve minus focus', () => {
  const f = fixture(() => response(snapshot()));
  f.state.snap.turn = { humanTurn: true, discarding: true, remainingDiscards: 6 };
  f.state.discardNeed = 6;
  f.state.discardSelected = { wood: 3, brick: 3 };
  const modal = f.node('#discardModal'), cards = f.node('#discardCards');
  modal.classList.add('open');
  const add = f.node('#woodAdd');
  add.id = '';
  add.setAttribute('data-discard-card', 'wood');
  cards.children = [add];
  add.focus();
  f.renderDiscard();
  assert.equal(f.node('#discardBtn').disabled, false);
  assert.equal(f.document.activeElement, f.node('#discardBtn'));
  const minus = f.node('#woodMinus');
  minus.id = '';
  minus.setAttribute('data-minus', 'wood');
  cards.children = [minus];
  cards.querySelector = () => minus;
  f.state.discardSelected.wood = 2;
  minus.focus();
  f.renderDiscard();
  assert.equal(f.node('#discardBtn').disabled, true);
  assert.equal(f.document.activeElement, minus);
});


test('Knight and Road Building return keyboard focus to the active board target', async () => {
  for (const [type, phase] of [['PLAY_KNIGHT_CARD', 'movingRobber'], ['PLAY_ROAD_BUILDING', 'roadBuilding']]) {
    const reply = deferred();
    const f = fixture(() => reply.promise);
    const card = f.node('#devCard');
    card.id = '';
    card.setAttribute('data-hand-dev', type);
    f.node('#handPanel').children = [card];
    f.node('#controlsPanel').children = [f.node('#roadButton')];
    const first = f.node('#boardFirst'), roving = f.node('#boardRoving');
    first.tabIndex = -1;
    roving.tabIndex = 0;
    f.node('#board').querySelectorAll = () => [first, roving];
    f.state.snap.actions = [{ index: 3, type }];
    card.focus();
    const pending = f.sendAction(3);
    card.isConnected = false;
    reply.resolve(response(snapshot({ revision: 2, turn: { humanTurn: true, over: false, [phase]: true } })));
    await pending;
    assert.equal(f.document.activeElement, roving);
    assert.equal(roving.getAttribute('tabindex'), '0');
    assert.equal(first.getAttribute('tabindex'), '-1');
    assert.equal(f.state.boardFocusPending, false);
  }
});


test('practice replay validation rejects malformed saves and keeps the current game', () => {
  const f = fixture(() => response(snapshot()));
  const valid = { version: 1, id: 'a'.repeat(32), seed: 0, actions: [0, 999], resigned: false };
  assert.equal(f.validPracticeReplay(valid), true);
  for (const bad of [{ seed: -1 }, { seed: 2 ** 31 }, { id: 'bad' }, { version: 2 },
    { actions: [-1] }, { actions: [1.5] }, { actions: [true] }, { actions: [1000] },
    { actions: new Array(4097).fill(0) }, { resigned: 'false' }]) {
    const resume = { ...valid, ...bad };
    assert.equal(f.validPracticeReplay(resume), false);
    const previous = f.state.snap;
    assert.throws(() => f.applySnapshot(snapshot({ id: valid.id, resume })), /replay was invalid/);
    assert.equal(f.state.snap, previous);
    assert.equal(f.storage.has('clairoPracticeSave'), false);
  }
});

test('an older tab preserves a newer same-game save while new games replace it', () => {
  const f = fixture(() => response(snapshot()));
  const id = 'b'.repeat(32);
  const resume = { version: 1, id, seed: 123, actions: [0, 1] };
  const newer = { resume: { ...resume, actions: [0, 1, 2, 3] }, revision: 4, reviews: [], events: [] };
  f.storage.set('clairoPracticeSave', JSON.stringify(newer));
  f.applySnapshot(snapshot({ id, revision: 2, resume }));
  assert.equal(f.state.snap.revision, 2);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).revision, 4);
  const freshId = 'c'.repeat(32);
  f.applySnapshot(snapshot({ id: freshId, revision: 0, resume: { ...resume, id: freshId, actions: [] } }));
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.id, freshId);
});

test('repeated same-revision public snapshots do not duplicate saved events', () => {
  const f = fixture(() => response(snapshot()));
  const id = 'd'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0] };
  const event = { actor: 'human', text: 'Built a road', t: 1 };
  f.applySnapshot(snapshot({ id, revision: 1, resume, events: [event] }));
  f.applySnapshot(snapshot({ id, revision: 1, resume, events: [event] }));
  assert.equal(f.state.snap.events.length, 1);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).events.length, 1);
});

test('Reset cannot open or replace a game while a request is pending', async () => {
  const reply = deferred();
  const f = fixture(() => reply.promise);
  f.bind();
  const current = f.state.snap;
  const pending = f.sendAction(3);
  f.node('#newGameBtn').onclick();
  assert.equal(f.node('#resetPane').open, false);
  assert.equal(await f.startMatch({ fromReset: true }), false);
  assert.equal(f.calls.length, 1);
  reply.reject(new Error('Offline'));
  await pending;
  assert.equal(f.state.snap, current);
  f.node('#newGameBtn').onclick();
  assert.equal(f.node('#resetPane').open, true);
});


test('divergent same-game tabs cannot replace the saved branch at higher revisions', () => {
  const f = fixture(() => response(snapshot()));
  const id = 'e'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1, 2] };
  const original = JSON.stringify({ resume, revision: 3, events: [], reviews: [] });
  f.storage.set('clairoPracticeSave', original);
  f.applySnapshot(snapshot({ id, revision: 4, resume: { ...resume, actions: [0, 9, 8, 7] } }));
  assert.equal(f.storage.get('clairoPracticeSave'), original);
  assert.match(f.node('#toast').textContent, /Another tab changed this game. Reload or reset/);
  assert.equal(f.state.saveConflictId, id);
  const firstToastTimer = f.state.toastTimer;
  f.applySnapshot(snapshot({ id, revision: 5, resume: { ...resume, actions: [0, 9, 8, 7, 6] } }));
  assert.equal(f.storage.get('clairoPracticeSave'), original);
  assert.equal(f.state.toastTimer, firstToastTimer);
});

test('a resigned replay survives a stale non-resigned retry with the same history', () => {
  const f = fixture(() => response(snapshot()));
  const id = 'f'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1], resigned: true };
  const original = JSON.stringify({ resume, revision: 3, events: [], reviews: [] });
  f.storage.set('clairoPracticeSave', original);
  f.applySnapshot(snapshot({ id, revision: 3, resume: { ...resume, resigned: false } }));
  assert.equal(f.storage.get('clairoPracticeSave'), original);
  assert.equal(f.state.saveConflictId, id);
});

test('identical retries and saved-prefix extensions still save normally', () => {
  for (const actions of [[0, 1], [0, 1, 2, 3]]) {
    const f = fixture(() => response(snapshot()));
    const id = '1'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1] };
    f.storage.set('clairoPracticeSave', JSON.stringify({ resume, revision: 2, events: [], reviews: [] }));
    f.applySnapshot(snapshot({ id, revision: actions.length, resume: { ...resume, actions } }));
    assert.deepEqual(JSON.parse(f.storage.get('clairoPracticeSave')).resume.actions, actions);
    assert.equal(f.state.saveConflictId, null);
    assert.doesNotMatch(f.node('#toast').textContent, /Another tab/);
  }
});


test('saved-game restore503 preserves the save and retries restore rather than starting new', async () => {
  let fails = true;
  const id = '2'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1] };
  const f = fixture(url => {
    assert.equal(url, '/api/state');
    return fails ? response({ error: 'Temporarily unavailable' }, 503)
      : response(snapshot({ id, revision: 2, training: true, resume }));
  }, { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = true;
  f.state.configLoaded = true;
  const original = JSON.stringify({ resume, reviews: [], events: [] });
  f.storage.set('clairoPracticeSave', original);
  await f.initializePracticeGame();
  assert.equal(f.calls.length, 1);
  assert.equal(f.storage.get('clairoPracticeSave'), original);
  assert.equal(f.state.snap, null);
  assert.equal(f.state.starting, false);
  assert.match(f.node('#controlsPanel').innerHTML, /Retry saved game/);
  assert.doesNotMatch(f.node('#coachContent').innerHTML, /retryStart/);
  assert.equal(f.document.activeElement, f.node('#retrySavedGame'));
  assert.match(f.state.startupError, /Temporarily unavailable/);
  fails = false;
  f.node('#retrySavedGame').isConnected = false; // Loading replaces the dock button.
  assert.equal(await f.node('#retrySavedGame').onclick(), true);
  assert.equal(f.document.activeElement, f.node('#newGameBtn'));
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls.some(call => call.url === '/api/new'), false);
  assert.equal(f.state.snap.id, id);
  assert.equal(f.state.pendingPracticeSave, null);
  assert.equal(f.state.startupError, '');
});

test('malformed local saves remain intact until a deliberate successful Reset', async () => {
  const id = '3'.repeat(32), resume = { version: 1, id, seed: 123, actions: [] };
  const f = fixture(url => {
    assert.equal(url, '/api/new');
    return response(snapshot({ id, revision: 0, training: true, resume }));
  }, { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = true;
  f.state.configLoaded = true;
  f.storage.set('clairoPracticeSave', '{bad json');
  await f.initializePracticeGame();
  assert.equal(f.calls.length, 0);
  assert.equal(f.storage.get('clairoPracticeSave'), '{bad json');
  assert.equal(await f.node('#retrySavedGame').onclick(), false);
  assert.equal(f.calls.length, 0);
  f.bind();
  f.node('#newGameBtn').onclick();
  assert.equal(f.node('#resetPane').open, true);
  assert.equal(await f.node('#freshBoardBtn').onclick(), true);
  assert.equal(f.calls.length, 1);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.id, id);
  assert.equal(f.state.pendingPracticeSave, null);
  assert.equal(f.state.startupError, '');
});


test('fresh-start failure keeps its coach retry separate from saved-game recovery', async () => {
  const f = fixture(() => response({ error: 'Temporarily unavailable' }, 503), { realHand: true, realCoach: true });
  f.state.snap = null;
  assert.equal(await f.startMatch(), false);
  assert.equal(f.state.pendingPracticeSave, null);
  assert.match(f.node('#coachContent').innerHTML, /id="retryStart"/);
  assert.doesNotMatch(f.node('#coachContent').innerHTML, /Retry saved game/);
  assert.equal(typeof f.node('#retryStart').onclick, 'function');
});


function decision(overrides = {}) {
  const move = { label: 'Road <safe>', type: 'BUILD_ROAD', preference: .5, rank: 1 };
  return { revision: 1, turn: 1, matched: true, chosen: move, recommended: move, ...overrides };
}

test('journal and export omit malformed rows and escape valid move text', async () => {
  const f = fixture(() => response(snapshot()));
  f.state.snap.coachReviews = [null, {}, decision(), decision({ turn: '<img src=x onerror=bad()>' }),
    decision({ chosen: { label: 'Road', type: 'BUILD_ROAD', preference: .5, rank: '<img>' } }),
    decision({ chosen: { label: 'Road', type: 'BUILD_ROAD', preference: -.1, rank: 1 } }),
    decision({ recommended: { label: 'Road', type: 'BUILD_ROAD', preference: 1.1, rank: 1 } }),
    decision({ matched: 'false' })];
  f.openDecisionReview();
  assert.equal(f.node('#reviewSummary').textContent, '1 decision · 1 matched Clairo');
  assert.match(f.node('#reviewList').innerHTML, /Road &lt;safe&gt;/);
  assert.doesNotMatch(f.node('#reviewList').innerHTML, /undefined|<img/);
  f.downloadDecisionReview();
  const record = JSON.parse(await f.blobs[0].text());
  assert.equal(record.seed, 123);
  assert.equal(record.model, 'Clairo by jho925');
  assert.equal(record.source, 'https://github.com/jho925/clairo');
  assert.equal(record.site, 'https://clairo-trainer.vercel.app/train');
  assert.equal(record.reviews.length, 1);
  assert.equal(record.reviews[0].turn, 1);
});

test('review closes back to its control or visible Reset after winner is hidden', () => {
  const f = fixture(() => response(snapshot()));
  f.bind();
  const review = f.node('#coachReviewTab');
  review.focus();
  f.openDecisionReview();
  f.node('#reviewClose').onclick();
  assert.equal(f.document.activeElement, review);
  const winnerReview = f.node('#practiceReviewBtn');
  f.node('#winnerModal').classList.add('open');
  winnerReview.focus();
  winnerReview.onclick();
  winnerReview.hidden = true;
  f.node('#reviewClose').onclick();
  assert.equal(f.document.activeElement, f.node('#newGameBtn'));
});

test('log actor metadata cannot create markup attributes', () => {
  const f = fixture(() => response(snapshot()));
  f.state.snap.events = [{ actor: 'bad" onclick="evil()', text: '<img src=x>', cards: 'invalid' }];
  f.renderLog();
  assert.match(f.node('#log').innerHTML, /bad&amp;|bad&quot;/);
  assert.match(f.node('#log').innerHTML, /&lt;img src=x&gt;/);
  assert.doesNotMatch(f.node('#log').innerHTML, /class="log-mark bad" onclick=/);
});

test('fresh reset clears journal and announces the board without stale placement instructions', async () => {
  const id = '4'.repeat(32), resume = { version: 1, id, seed: 123, actions: [] };
  const f = fixture(url => response(url === '/api/new' ? snapshot({ id, revision: 0, resume }) : {}));
  f.state.snap.coachReviews = [decision()];
  assert.equal(await f.startMatch({ fromReset: true }), true);
  assert.equal(f.state.snap.coachReviews.length, 0);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).reviews.length, 0);
  assert.equal(f.node('#toast').textContent, 'Board ready.');
});


test('future saved decisions are omitted from restored journal metadata', () => {
  const f = fixture(() => response(snapshot()));
  const id = '5'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1] };
  f.applySnapshot(snapshot({ id, revision: 2, resume, coachReviews: [decision(), decision({ revision: 99 })] }));
  assert.equal(f.state.snap.coachReviews.length, 1);
  f.openDecisionReview();
  assert.doesNotMatch(f.node('#reviewList').innerHTML, /undefined/);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).reviews.length, 1);
});

test('log cards ignore prototype keys and malformed resource metadata', () => {
  const f = fixture(() => response(snapshot()));
  f.state.snap.events = [{ actor: 'human', text: 'Gained cards', cards: ['__proto__', 'constructor', {}, 'wood'] }];
  f.renderLog();
  assert.doesNotMatch(f.node('#log').innerHTML, /undefined|__proto__|constructor/);
  assert.match(f.node('#log').innerHTML, /i-wood/);
});


test('an old-game continuation cannot overwrite another tab’s reset save', () => {
  const oldId = '6'.repeat(32), freshId = '7'.repeat(32);
  for (const fresh of [{ id: freshId, seed: 123 }, { id: oldId, seed: 456 }]) {
    const f = fixture(() => response(snapshot()));
    f.state.snap = snapshot({ id: oldId });
    const oldResume = { version: 1, id: oldId, seed: 123, actions: [0, 1] };
    const freshSave = JSON.stringify({ resume: { ...oldResume, ...fresh, actions: [] }, revision: 0 });
    f.storage.set('clairoPracticeSave', freshSave);
    f.applySnapshot(snapshot({ id: oldId, revision: 2, resume: oldResume }));
    assert.equal(f.storage.get('clairoPracticeSave'), freshSave);
    assert.equal(f.state.saveConflictId, oldId);
  }
});

test('deliberate Reset with a new ID replaces another tab’s save', async () => {
  const oldId = '6'.repeat(32), freshId = '7'.repeat(32), resetId = '8'.repeat(32);
  const resume = { version: 1, id: resetId, seed: 789, actions: [] };
  const f = fixture(url => response(url === '/api/new' ? snapshot({ id: resetId, revision: 0, resume }) : {}));
  f.state.snap = snapshot({ id: oldId });
  f.storage.set('clairoPracticeSave', JSON.stringify({ resume: { ...resume, id: freshId }, revision: 0 }));
  assert.equal(await f.startMatch({ fromReset: true }), true);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.id, resetId);
  assert.equal(f.state.saveConflictId, null);
});

test('pending old-record restore preserves a different reset save while same-record restores persist', async () => {
  const oldId = '9'.repeat(32), freshId = '0'.repeat(32);
  const resume = { version: 1, id: oldId, seed: 123, actions: [0, 1] };
  const original = JSON.stringify({ resume, revision: 2, reviews: [], events: [] });
  for (const otherTabReset of [false, true]) {
    const f = fixture(() => response(snapshot({ id: oldId, revision: 2, training: true, resume })), { realHand: true });
    f.state.snap = null;
    const saved = otherTabReset ? JSON.stringify({ resume: { ...resume, id: freshId, actions: [] }, revision: 0 }) : original;
    f.storage.set('clairoPracticeSave', saved);
    assert.equal(await f.restorePracticeGame(original, true), true);
    assert.equal(f.state.snap.id, oldId);
    if (otherTabReset) {
      assert.equal(f.storage.get('clairoPracticeSave'), saved);
      assert.equal(f.state.saveConflictId, oldId);
    } else {
      assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.id, oldId);
      assert.equal(f.state.saveConflictId, null);
    }
  }
});


test('invalid new-game replay keeps Reset open with the previous game and review', async () => {
  const id = 'a'.repeat(32);
  const f = fixture(() => response(snapshot({ id, revision: 0, resume: { version: 1, id, seed: -1, actions: [] } })));
  const previous = f.state.snap;
  previous.coachReviews = [decision()];
  f.state.winnerId = 'old-winner';
  f.node('#resetPane').showModal();
  assert.equal(await f.startMatch({ fromReset: true }), false);
  assert.equal(f.state.snap, previous);
  assert.equal(f.state.snap.coachReviews.length, 1);
  assert.equal(f.state.winnerId, 'old-winner');
  assert.equal(f.node('#resetPane').open, true);
  assert.match(f.node('#resetError').textContent, /replay was invalid/);
  assert.equal(f.node('#freshBoardBtn').disabled, false);
  assert.equal(f.document.activeElement, f.node('#freshBoardBtn'));
});

test('successful Reset in private storage preserves the saving warning', async () => {
  const id = 'b'.repeat(32), resume = { version: 1, id, seed: 123, actions: [] };
  const f = fixture(url => response(url === '/api/new' ? snapshot({ id, revision: 0, resume }) : {}), { storageWritesFail: true });
  f.storage.set('clairoPracticeSave', 'previous save');
  assert.equal(await f.startMatch({ fromReset: true }), true);
  assert.equal(f.state.snap.id, id);
  assert.equal(f.storage.get('clairoPracticeSave'), 'previous save');
  assert.match(f.node('#toast').textContent, /Browser saving is unavailable/);
  assert.equal(f.node('#toast').classList.contains('bad'), true);
  assert.doesNotMatch(f.node('#toast').textContent, /Board ready/);
});


test('successful Reset focuses an initial board target or Reset after loading clears', async () => {
  for (const hasTarget of [true, false]) {
    const id = 'c'.repeat(32), resume = { version: 1, id, seed: 123, actions: [] };
    const f = fixture(url => response(url === '/api/new' ? snapshot({ id, revision: 0, resume,
      turn: { initial: true, humanTurn: true, over: false } }) : {}));
    f.document.body = f.node('#body');
    f.document.body.focus();
    f.bind();
    const target = f.node('#initialSettlement');
    f.node('#board').querySelectorAll = () => hasTarget ? [target] : [];
    f.node('#resetPane').showModal();
    assert.equal(await f.startMatch({ fromReset: true }), true);
    assert.equal(f.state.starting, false);
    assert.equal(f.document.activeElement, hasTarget ? target : f.node('#newGameBtn'));
    if (hasTarget) assert.equal(target.getAttribute('tabindex'), '0');
  }
});

test('ordinary startup preserves its existing focus behavior', async () => {
  const f = fixture(() => response(snapshot({ id: 'fresh-game', revision: 0 })), { realHand: true });
  f.document.body = f.node('#body');
  f.document.body.focus();
  const target = f.node('#initialSettlement');
  f.node('#board').querySelectorAll = () => [target];
  assert.equal(await f.startMatch(), true);
  assert.equal(f.document.activeElement, f.document.body);
});


test('Costs toggle and keyboard Close/Escape sync disclosure state and return focus', () => {
  const f = fixture(() => response(snapshot()));
  const popover = f.node('#costsPopover'), button = f.node('#costsBtn'), close = f.node('#closeCostsBtn');
  popover.classList.add('hidden');
  popover.children = [close];
  f.bind();
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  button.focus();
  button.onclick();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(popover.classList.contains('hidden'), false);
  close.focus();
  close.onclick();
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(f.document.activeElement, button);
  button.onclick();
  close.focus();
  const escape = boardEvent(close, 'Escape');
  f.listeners.get('keydown')(escape);
  assert.equal(escape.prevented, true);
  assert.equal(popover.classList.contains('hidden'), true);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(f.document.activeElement, button);
});

test('Costs pointer dismissal preserves outside interaction focus', () => {
  const f = fixture(() => response(snapshot()));
  const popover = f.node('#costsPopover'), button = f.node('#costsBtn'), close = f.node('#closeCostsBtn'), outside = f.node('#outside');
  popover.classList.add('hidden');
  popover.children = [close];
  f.bind();
  button.onclick();
  close.focus();
  f.listeners.get('pointerdown')({ target: close });
  assert.equal(popover.classList.contains('hidden'), false);
  f.listeners.get('pointerdown')({ target: outside });
  assert.equal(popover.classList.contains('hidden'), true);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(f.document.activeElement, close); // Pointer default will move focus; the handler must not steal it.
  outside.focus();
  button.onclick();
  const escape = boardEvent(outside, 'Escape');
  f.listeners.get('keydown')(escape);
  assert.equal(f.document.activeElement, outside);
});


function placementTarget(kind, value, coordinates, matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) {
  return { dataset: kind === 'node' ? { kind, node: String(value) } : kind === 'edge' ? { kind, edge: value } : { kind, index: String(value) },
    getAttribute: name => coordinates[name] == null ? null : String(coordinates[name]),
    getScreenCTM: () => matrix, closest() { return this; } };
}

function placementClick(x, y, target = { closest: () => null }, pointerType = 'touch') {
  return { target, clientX: x, clientY: y, pointerType };
}

test('touch near misses snap to the nearest legal node using transformed screen coordinates', async () => {
  const f = fixture(() => response(snapshot({ revision: 2 })));
  f.state.mode = 'settlement';
  f.state.snap.actions = [{ index: 3, type: 'BUILD_SETTLEMENT', value: 1 }];
  const matrix = { a: 0, b: 2, c: -2, d: 0, e: 100, f: 20 };
  const legal = placementTarget('node', 1, { cx: 10, cy: 10 }, matrix); // Screen center80,40.
  const illegal = placementTarget('node', 2, { cx: 11, cy: 10 }, matrix);
  f.node('#board').querySelectorAll = () => [illegal, legal];
  assert.equal(f.nearbyPlacementTarget(placementClick(90, 45)), legal);
  f.onBoardClick(placementClick(90, 45));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.index, 3);
  await new Promise(resolve => setImmediate(resolve));
});

test('touch road near misses use segment distance and reject shared endpoint ambiguity', async () => {
  const f = fixture(() => response(snapshot({ revision: 2 })));
  f.state.mode = 'road';
  f.state.snap.actions = [{ index: 3, type: 'BUILD_ROAD', value: [1, 2] }, { index: 4, type: 'BUILD_ROAD', value: [1, 3] }];
  const horizontal = placementTarget('edge', '1-2', { x1: 0, y1: 0, x2: 60, y2: 0 });
  const vertical = placementTarget('edge', '1-3', { x1: 0, y1: 0, x2: 0, y2: 60 });
  f.node('#board').querySelectorAll = () => [vertical, horizontal];
  f.onBoardClick(placementClick(0, 0, vertical)); // A direct paint-order hit must not choose a branch.
  assert.equal(f.calls.length, 0);
  assert.equal(f.state.mode, 'road');
  assert.equal(f.nearbyPlacementTarget(placementClick(30, 15)), horizontal);
  f.onBoardClick(placementClick(30, 15));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.index, 3);
  await new Promise(resolve => setImmediate(resolve));
});

test('far touches preserve build mode; mouse misses retain cancellation behavior', () => {
  const f = fixture(() => response(snapshot()));
  f.state.mode = 'road';
  f.state.snap.actions = [{ index: 3, type: 'BUILD_ROAD', value: [1, 2] }];
  f.node('#board').querySelectorAll = () => [placementTarget('edge', '1-2', { x1: 0, y1: 0, x2: 60, y2: 0 })];
  f.onBoardClick(placementClick(30, 23));
  assert.equal(f.state.mode, 'road');
  assert.equal(f.calls.length, 0);
  // Stub rendering on cancellation; the behavior under test is the mode decision.
  f.state.snap = null;
  f.onBoardClick(placementClick(30, 23, { closest: () => null }, 'mouse'));
  assert.equal(f.state.mode, null);
});

test('touch snapping never selects robber hexes and respects pending guards', () => {
  const f = fixture(() => response(snapshot()));
  f.state.snap.actions = [{ index: 3, type: 'MOVE_ROBBER' }];
  const hex = placementTarget('hex', 3, { cx: 0, cy: 0 });
  f.node('#board').querySelectorAll = () => [hex];
  assert.equal(f.nearbyPlacementTarget(placementClick(0, 0)), null);
  f.onBoardClick(placementClick(0, 0));
  assert.equal(f.calls.length, 0);
  f.state.mode = 'road';
  for (const flag of ['busy', 'starting']) {
    f.state[flag] = true;
    f.onBoardClick(placementClick(0, 0));
    assert.equal(f.state.mode, 'road');
    assert.equal(f.calls.length, 0);
    f.state[flag] = false;
  }
});


test('coarse-device assistive clicks and mouse clicks preserve their direct legal target', async () => {
  for (const eventFields of [{ detail: 0, pointerType: '' }, { detail: 1, pointerType: 'mouse' }]) {
    const f = fixture(() => response(snapshot({ revision: 2 })), { coarsePointer: true });
    f.state.mode = 'road';
    f.state.snap.actions = [{ index: 3, type: 'BUILD_ROAD', value: [1, 2] }, { index: 4, type: 'BUILD_ROAD', value: [1, 3] }];
    const horizontal = placementTarget('edge', '1-2', { x1: 0, y1: 0, x2: 60, y2: 0 });
    const vertical = placementTarget('edge', '1-3', { x1: 0, y1: 0, x2: 0, y2: 60 });
    f.node('#board').querySelectorAll = () => [horizontal, vertical];
    f.onBoardClick({ ...placementClick(0, 0, vertical), ...eventFields });
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.index, 4);
    await new Promise(resolve => setImmediate(resolve));
  }
});

test('touch road ambiguity is independent of paint order, even with zero detail', () => {
  const f = fixture(() => response(snapshot()));
  f.state.mode = 'road';
  f.state.snap.actions = [{ index: 3, type: 'BUILD_ROAD', value: [1, 2] }, { index: 4, type: 'BUILD_ROAD', value: [1, 3] }];
  const horizontal = placementTarget('edge', '1-2', { x1: 0, y1: 0, x2: 60, y2: 0 });
  const vertical = placementTarget('edge', '1-3', { x1: 0, y1: 0, x2: 0, y2: 60 });
  for (const targets of [[horizontal, vertical], [vertical, horizontal]]) {
    f.node('#board').querySelectorAll = () => targets;
    f.onBoardClick({ ...placementClick(0, 0, targets[0]), detail: 0 });
    assert.equal(f.calls.length, 0);
    assert.equal(f.state.mode, 'road');
  }
});

test('missing, nonfinite, and hidden SVG geometry cannot cause touch placement', () => {
  const f = fixture(() => response(snapshot()));
  f.state.snap.actions = [{ index: 3, type: 'BUILD_SETTLEMENT', value: 1 }];
  f.state.mode = 'settlement';
  for (const target of [
    placementTarget('node', 1, { cy: 0 }),
    placementTarget('node', 1, { cx: '', cy: 0 }),
    placementTarget('node', 1, { cx: 'bad', cy: 0 }),
    placementTarget('node', 1, { cx: 0, cy: 0 }, null),
    placementTarget('node', 1, { cx: 0, cy: 0 }, { a: Infinity, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    placementTarget('node', 1, { cx: 0, cy: 0 }, { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 }),
  ]) {
    f.node('#board').querySelectorAll = () => [target];
    assert.equal(f.nearbyPlacementTarget(placementClick(0, 0)), null);
    f.onBoardClick(placementClick(0, 0));
    assert.equal(f.calls.length, 0);
    assert.equal(f.state.mode, 'settlement');
  }
});

test('automatic first start adopts a valid save that appears while new-game request is pending', async () => {
  const initial = deferred();
  const newId = 'd'.repeat(32), savedId = 'e'.repeat(32);
  const newResume = { version: 1, id: newId, seed: 123, actions: [] };
  const savedResume = { version: 1, id: savedId, seed: 456, actions: [0, 1] };
  const f = fixture(url => url === '/api/new' ? initial.promise
    : response(snapshot({ id: savedId, revision: 2, training: true, resume: savedResume })), { realHand: true, realControls: true });
  f.state.snap = null;
  f.state.stateless = true;
  const pending = f.startMatch();
  const appearedSave = JSON.stringify({ resume: savedResume, revision: 2, reviews: [], events: [] });
  f.storage.set('clairoPracticeSave', appearedSave);
  initial.resolve(response(snapshot({ id: newId, revision: 0, training: true, resume: newResume })));
  assert.equal(await pending, true);
  assert.equal(f.state.snap.id, savedId);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.id, savedId);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/new', '/api/state']);
  assert.equal(f.node('#controlsPanel').htmlWrites, 1); // Restore owns the final interactive redraw.
  assert.equal(f.state.pendingPracticeSave, null);
});


test('explicit first Reset still replaces a save appearing during its pending request', async () => {
  const initial = deferred();
  const newId = 'd'.repeat(32), savedId = 'e'.repeat(32), newResume = { version: 1, id: newId, seed: 123, actions: [] };
  const f = fixture(() => initial.promise);
  f.state.snap = null;
  f.state.stateless = true;
  const pending = f.startMatch({ fromReset: true });
  f.storage.set('clairoPracticeSave', JSON.stringify({ resume: { ...newResume, id: savedId, actions: [0, 1] }, revision: 2 }));
  initial.resolve(response(snapshot({ id: newId, revision: 0, training: true, resume: newResume })));
  assert.equal(await pending, true);
  assert.equal(f.state.snap.id, newId);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.id, newId);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/new']);
});

test('appeared-save adoption failure preserves it and exposes the saved-game retry', async () => {
  const initial = deferred();
  let fails = true;
  const newId = 'd'.repeat(32), savedId = 'e'.repeat(32), savedResume = { version: 1, id: savedId, seed: 456, actions: [0, 1] };
  const f = fixture(url => url === '/api/new' ? initial.promise : fails ? response({ error: 'Offline' }, 503)
    : response(snapshot({ id: savedId, revision: 2, training: true, resume: savedResume })), { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = true;
  const pending = f.startMatch();
  const appearedSave = JSON.stringify({ resume: savedResume, revision: 2, reviews: [], events: [] });
  f.storage.set('clairoPracticeSave', appearedSave);
  initial.resolve(response(snapshot({ id: newId, revision: 0, training: true,
    resume: { version: 1, id: newId, seed: 123, actions: [] } })));
  assert.equal(await pending, false);
  assert.equal(f.state.snap, null);
  assert.equal(f.state.starting, false);
  assert.equal(f.storage.get('clairoPracticeSave'), appearedSave);
  assert.match(f.node('#controlsPanel').innerHTML, /Retry saved game/);
  fails = false;
  assert.equal(await f.node('#retrySavedGame').onclick(), true);
  assert.equal(f.state.snap.id, savedId);
  assert.equal(f.calls.filter(call => call.url === '/api/new').length, 1);
});

test('a malformed save appearing during automatic startup remains until deliberate Reset', async () => {
  const initial = deferred(), newId = 'd'.repeat(32);
  const f = fixture(() => initial.promise, { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = true;
  const pending = f.startMatch();
  f.storage.set('clairoPracticeSave', '{broken');
  initial.resolve(response(snapshot({ id: newId, revision: 0, training: true,
    resume: { version: 1, id: newId, seed: 123, actions: [] } })));
  assert.equal(await pending, false);
  assert.equal(f.storage.get('clairoPracticeSave'), '{broken');
  assert.equal(f.state.snap, null);
  assert.equal(f.state.pendingPracticeSave, '{broken');
  assert.equal(f.calls.length, 1);
});


test('automatic startup remains usable when browser saves cannot be read', async () => {
  const id = 'f'.repeat(32), resume = { version: 1, id, seed: 123, actions: [] };
  const f = fixture(() => response(snapshot({ id, revision: 0, training: true, resume })), { realHand: true, storageReadsFail: true, storageWritesFail: true });
  f.state.snap = null;
  f.state.stateless = true;
  assert.equal(await f.startMatch(), true);
  assert.equal(f.state.snap.id, id);
  assert.equal(f.state.starting, false);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/new']);
  assert.match(f.node('#toast').textContent, /Browser saving is unavailable/);
});

test('an empty saved slot does not block automatic startup', async () => {
  const id = 'f'.repeat(32), resume = { version: 1, id, seed: 123, actions: [] };
  const f = fixture(() => response(snapshot({ id, revision: 0, training: true, resume })), { realHand: true });
  f.state.snap = null;
  f.state.stateless = true;
  f.storage.set('clairoPracticeSave', '');
  assert.equal(await f.startMatch(), true);
  assert.equal(f.state.snap.id, id);
  assert.equal(JSON.parse(f.storage.get('clairoPracticeSave')).resume.id, id);
  assert.equal(f.calls.length, 1);
});


test('failed public restore can restart its saved board, including seed zero', async () => {
  for (const seed of [0, 137]) {
    const savedId = '1'.repeat(32), newId = '2'.repeat(32);
    const resume = { version: 1, id: savedId, seed, actions: [0, 1] };
    const f = fixture(url => url === '/api/state' ? response({ error: 'Unavailable' }, 503)
      : response(snapshot({ id: newId, revision: 0, training: true, config: { seed }, resume: { ...resume, id: newId, actions: [] } })), { realHand: true, realCoach: true });
    f.state.snap = null;
    const saved = JSON.stringify({ resume, reviews: [], events: [] });
    f.storage.set('clairoPracticeSave', saved);
    assert.equal(await f.restorePracticeGame(saved, true), false);
    f.bind();
    f.node('#newGameBtn').onclick();
    assert.equal(f.node('#restartBoardBtn').hidden, false);
    assert.equal(f.node('#restartBoardBtn').disabled, false);
    assert.equal(await f.node('#restartBoardBtn').onclick(), true);
    const request = f.calls.find(call => call.url === '/api/new');
    assert.equal(request.body.seed, seed);
    assert.equal(request.body.resume, undefined);
    assert.equal(f.state.snap.coachReviews.length, 0);
    assert.equal(f.state.pendingPracticeSave, null);
  }
});

test('same-board Reset rejects malformed pending records and prefers the visible board', async () => {
  const f = fixture(() => response(snapshot({ id: 'fresh-game', revision: 0 })));
  f.bind();
  f.state.snap = null;
  for (const saved of ['{broken', JSON.stringify({ resume: { version: 1, id: 'bad', seed: 0, actions: [] } }), null]) {
    f.state.pendingPracticeSave = saved;
    f.node('#newGameBtn').onclick();
    assert.equal(f.node('#restartBoardBtn').disabled, true);
    assert.equal(await f.node('#restartBoardBtn').onclick(), undefined);
    assert.equal(f.calls.length, 0);
    f.node('#resetCancel').onclick();
  }
  f.state.snap = snapshot({ config: { seed: 321 } });
  f.state.pendingPracticeSave = JSON.stringify({ resume: { version: 1, id: '1'.repeat(32), seed: 0, actions: [] } });
  f.node('#newGameBtn').onclick();
  assert.equal(await f.node('#restartBoardBtn').onclick(), true);
  assert.equal(f.calls[0].body.seed, 321);
});


function hint(revision) {
  return { revision, choices: [{ index: 3, label: 'End turn', fact: 'Consider your next build.', preference: 1 }], forced: false };
}

test('successful Reset releases Hint and stale old results/errors cannot clear a newer request', async () => {
  for (const oldFails of [false, true]) {
    const oldHint = deferred(), newHint = deferred();
    let hintCalls = 0;
    const f = fixture(url => url === '/api/coach' ? (++hintCalls === 1 ? oldHint.promise : newHint.promise)
      : response(url === '/api/new' ? snapshot({ id: 'new-game', revision: 0 }) : {}), { realHand: true, realCoach: true, realHint: true });
    const oldRequest = f.requestHint();
    assert.equal(f.state.coachLoading, true);
    assert.equal(await f.startMatch({ fromReset: true }), true);
    assert.equal(f.state.coachLoading, false);
    assert.doesNotMatch(f.node('#coachContent').innerHTML, /disabled>Thinking/);
    const newRequest = f.requestHint();
    const owner = f.state.coachRequestToken;
    assert.equal(hintCalls, 2);
    if (oldFails) oldHint.reject(new Error('Old game failed'));
    else oldHint.resolve(response(hint(1)));
    await oldRequest;
    assert.equal(f.state.coachRequestToken, owner);
    assert.equal(f.state.coachLoading, true);
    assert.equal(f.state.coachError, '');
    assert.equal(f.state.coach, null);
    assert.equal(f.boardRenders(), 0);
    newHint.resolve(response(hint(0)));
    await newRequest;
    assert.equal(f.state.coachLoading, false);
    assert.equal(f.state.coachRequestToken, null);
    assert.equal(f.state.coach.revision, 0);
    assert.equal(f.boardRenders(), 1);
  }
});

test('failed Reset retains the current game’s pending Hint', async () => {
  const oldHint = deferred();
  const f = fixture(url => url === '/api/coach' ? oldHint.promise : Promise.reject(new Error('Reset unavailable')),
    { realHand: true, realCoach: true, realHint: true });
  const original = f.state.snap;
  const pending = f.requestHint(), owner = f.state.coachRequestToken;
  assert.equal(await f.startMatch({ fromReset: true }), false);
  assert.equal(f.state.snap, original);
  assert.equal(f.state.coachRequestToken, owner);
  assert.equal(f.state.coachLoading, true);
  oldHint.resolve(response(hint(1)));
  await pending;
  assert.equal(f.state.coach.revision, 1);
  assert.equal(f.state.coachLoading, false);
  assert.equal(f.boardRenders(), 1);
});

test('same-game same-revision snapshots preserve pending Hint ownership', async () => {
  const reply = deferred();
  const f = fixture(() => reply.promise, { realHand: true, realCoach: true, realHint: true });
  const pending = f.requestHint(), owner = f.state.coachRequestToken;
  f.applySnapshot(snapshot());
  assert.equal(f.state.coachRequestToken, owner);
  assert.equal(f.state.coachLoading, true);
  reply.resolve(response(hint(1)));
  await pending;
  assert.equal(f.state.coach.revision, 1);
  assert.equal(f.state.coachLoading, false);
});

test('unavailable config ignores an empty public slot and restores the serverful save', async () => {
  const f = fixture(url => {
    assert.equal(url, '/api/state?game=old-game');
    return response(snapshot({ training: true }));
  }, { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = false;
  f.state.configLoaded = false;
  f.storage.set('clairoPractice', 'old-game');
  f.storage.set('clairoPracticeSave', '');
  await f.initializePracticeGame();
  assert.equal(f.state.snap.id, 'old-game');
  assert.equal(f.state.stateless, false);
  assert.equal(f.state.pendingPracticeSave, null);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/state?game=old-game']);
});

test('unavailable config still preserves a nonempty malformed public save for recovery', async () => {
  const f = fixture(() => { throw new Error('No request expected'); }, { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = false;
  f.state.configLoaded = false;
  f.storage.set('clairoPractice', 'old-game');
  f.storage.set('clairoPracticeSave', '{broken');
  await f.initializePracticeGame();
  assert.equal(f.state.snap, null);
  assert.equal(f.state.stateless, true);
  assert.equal(f.state.pendingPracticeSave, '{broken');
  assert.equal(f.storage.get('clairoPracticeSave'), '{broken');
  assert.match(f.node('#controlsPanel').innerHTML, /Retry saved game/);
  assert.equal(f.calls.length, 0);
});

test('initializer treats exactly empty browser-save slots as absent', async () => {
  const id = 'a'.repeat(32), resume = { version: 1, id, seed: 123, actions: [] };
  const f = fixture(() => response(snapshot({ id, revision: 0, training: true, resume })), { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = true;
  f.state.configLoaded = true;
  f.storage.set('clairoPracticeSave', '');
  await f.initializePracticeGame();
  assert.equal(f.state.snap.id, id);
  assert.equal(f.state.pendingPracticeSave, null);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/new']);
});


test('failed automatic new-game request adopts an appeared save through one state request', async () => {
  const initial = deferred(), id = 'b'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1] };
  const f = fixture(url => url === '/api/new' ? initial.promise
    : response(snapshot({ id, revision: 2, training: true, resume })), { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = true;
  const pending = f.startMatch();
  f.storage.set('clairoPracticeSave', JSON.stringify({ resume, revision: 2 }));
  initial.resolve(response({ error: 'New game unavailable' }, 503));
  assert.equal(await pending, true);
  assert.equal(f.state.snap.id, id);
  assert.equal(f.state.startupError, '');
  assert.equal(f.state.pendingPracticeSave, null);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/new', '/api/state']);
});

test('failed automatic-new adoption keeps saved-game retry when state restore also fails', async () => {
  const initial = deferred(), id = 'b'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1] };
  let restoreFails = true;
  const f = fixture(url => url === '/api/new' ? initial.promise : restoreFails ? response({ error: 'State unavailable' }, 503)
    : response(snapshot({ id, revision: 2, training: true, resume })), { realHand: true, realCoach: true });
  f.state.snap = null;
  f.state.stateless = true;
  const pending = f.startMatch(), saved = JSON.stringify({ resume, revision: 2 });
  f.storage.set('clairoPracticeSave', saved);
  initial.resolve(response({ error: 'New game unavailable' }, 503));
  assert.equal(await pending, false);
  assert.equal(f.storage.get('clairoPracticeSave'), saved);
  assert.equal(f.state.pendingPracticeSave, saved);
  assert.match(f.state.startupError, /State unavailable/);
  assert.match(f.node('#controlsPanel').innerHTML, /Retry saved game/);
  restoreFails = false;
  assert.equal(await f.node('#retrySavedGame').onclick(), true);
  assert.equal(f.state.snap.id, id);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/new', '/api/state', '/api/state']);
});

test('explicit Reset failure never adopts a concurrently appeared save', async () => {
  const initial = deferred(), id = 'b'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1] };
  const f = fixture(() => initial.promise);
  const original = f.state.snap;
  f.node('#resetPane').showModal();
  const pending = f.startMatch({ fromReset: true }), saved = JSON.stringify({ resume, revision: 2 });
  f.storage.set('clairoPracticeSave', saved);
  initial.resolve(response({ error: 'Reset unavailable' }, 503));
  assert.equal(await pending, false);
  assert.equal(f.state.snap, original);
  assert.equal(f.node('#resetPane').open, true);
  assert.equal(f.storage.get('clairoPracticeSave'), saved);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/new']);
});

test('failed automatic startup leaves absent, malformed, and unreadable saves unchanged', async () => {
  for (const record of [null, '{broken', 'unreadable']) {
    const f = fixture(() => response({ error: 'New game unavailable' }, 503),
      { realHand: true, realCoach: true, storageReadsFail: record === 'unreadable' });
    f.state.snap = null;
    f.state.stateless = true;
    if (record !== null) f.storage.set('clairoPracticeSave', record);
    assert.equal(await f.startMatch(), false);
    assert.equal(f.state.pendingPracticeSave, null);
    assert.match(f.state.startupError, /New game unavailable/);
    assert.deepEqual(f.calls.map(call => call.url), ['/api/new']);
    if (record !== null) assert.equal(f.storage.get('clairoPracticeSave'), record);
  }
});


test('malformed player and action responses cannot replace the game or save during Reset', async () => {
  const id = 'c'.repeat(32), resume = { version: 1, id, seed: 123, actions: [] };
  const human = { isBot: false, color: 'red', resources: [4, 4, 0, 0, 0] }, bot = { isBot: true, color: 'blue', resources: null, devCards: null };
  const invalid = [
    { players: [null, null] }, { players: [human, human] }, { players: [bot, bot] },
    { players: [{ ...human, color: 'bad' }, bot] },
    { players: [{ ...human, resources: 'cards' }, bot] },
    { players: [{ ...human, resources: [0, -1, 0, 0, 0] }, bot] },
    { players: [{ ...human, devCards: { knight: 1 } }, bot] },
    { actions: [null] }, { actions: [{ index: '3', type: 'END_TURN' }] }, { actions: [{ index: 3 }] },
  ];
  for (const bad of invalid) {
    const f = fixture(() => response(snapshot({ id, revision: 0, training: true, resume, ...bad })), { realHand: true });
    const original = f.state.snap;
    original.coachReviews = [decision()];
    f.storage.set('clairoPracticeSave', 'original save');
    f.node('#resetPane').showModal();
    assert.equal(await f.startMatch({ fromReset: true }), false);
    assert.equal(f.state.snap, original);
    assert.equal(f.storage.get('clairoPracticeSave'), 'original save');
    assert.equal(f.node('#resetPane').open, true);
    assert.match(f.node('#resetError').textContent, /response was incomplete/);
    assert.equal(f.state.starting, false);
  }
});

test('malformed restore players preserve the replay and expose saved-game retry', async () => {
  const id = 'd'.repeat(32), resume = { version: 1, id, seed: 123, actions: [0, 1] };
  const saved = JSON.stringify({ resume, revision: 2, reviews: [], events: [] });
  const f = fixture(() => response(snapshot({ id, revision: 2, training: true, resume, players: [null, null] })),
    { realHand: true, realCoach: true });
  f.state.snap = null;
  f.storage.set('clairoPracticeSave', saved);
  assert.equal(await f.restorePracticeGame(saved, true), false);
  assert.equal(f.state.snap, null);
  assert.equal(f.storage.get('clairoPracticeSave'), saved);
  assert.equal(f.state.pendingPracticeSave, saved);
  assert.match(f.node('#controlsPanel').innerHTML, /Retry saved game/);
  assert.equal(f.state.starting, false);
});

test('compatible player snapshots allow hidden bot cards and optional development cards', () => {
  const f = fixture(() => response(snapshot()));
  const players = [{ isBot: false, color: 'red', resources: [4, 4, 0, 0, 0] },
    { isBot: true, color: 'blue', resources: null, devCards: null }];
  f.applySnapshot(snapshot({ revision: 2, players }));
  assert.equal(f.state.snap.revision, 2);
  assert.equal(f.state.snap.players[1].resources, null);
});
