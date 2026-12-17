(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const RESOURCES = ["wood", "brick", "sheep", "wheat", "ore"];
  const RES = {
    wood:  { name: "Wood",  hi: "#568a50", lo: "#2d603b", icon: "i-wood" },
    brick: { name: "Brick", hi: "#d28b5a", lo: "#ac603f", icon: "i-brick" },
    sheep: { name: "Sheep", hi: "#b8cb79", lo: "#8ba75a", icon: "i-sheep" },
    wheat: { name: "Wheat", hi: "#ebca63", lo: "#cc9e38", icon: "i-wheat" },
    ore:   { name: "Ore",   hi: "#a9b9bf", lo: "#748a96", icon: "i-ore" },
    desert:{ name: "Desert",hi: "#d8c9a1", lo: "#bbab82", icon: "i-desert" },
  };
  const PLAYER = {
    red:  { hi: "#c74e36", lo: "#86392f", name: "Red" },
    blue: { hi: "#3383af", lo: "#31596f", name: "Blue" },
  };
  const DEV = {
    KNIGHT: { name: "Knight", icon: "i-knight" },
    YEAR_OF_PLENTY: { name: "Year of Plenty", icon: "i-yop" },
    MONOPOLY: { name: "Monopoly", icon: "i-monopoly" },
    ROAD_BUILDING: { name: "Road Building", icon: "i-road" },
    VICTORY_POINT: { name: "Victory Point", icon: "i-vp" },
  };
  const DEV_ORDER = ["KNIGHT", "YEAR_OF_PLENTY", "MONOPOLY", "ROAD_BUILDING", "VICTORY_POINT"];
  const COSTS = {
    road: ["wood", "brick"],
    settlement: ["wood", "brick", "sheep", "wheat"],
    city: ["wheat", "wheat", "ore", "ore", "ore"],
    dev: ["sheep", "wheat", "ore"],
  };
  const SQRT3 = Math.sqrt(3);
  const TRAINING = location.pathname === "/train";

  const state = {
    snap: null,
    pendingMatch: null,
    user: null,
    stats: null,
    authMode: "login",
    busy: false,
    starting: false,
    mode: null,
    discardNeed: -1,
    discardSelected: {},
    picker: null,
    toastTimer: null,
    winnerId: null,
    lastRevision: -1,
    board: null,
    showIntersectionIds: false,
    boardFocusPending: false,
    timerKind: null,
    timerEndsAt: 0,
    timerTotal: 0,
    timerExpiredRev: -1,
    wasMovingRobber: false,
    robberReadyAt: 0,
    presets: [],
    selectedPreset: 0,
    coach: null,
    coachLoading: false,
    coachRequestToken: null,
    coachError: "",
    coachHighlight: null,
    stateless: false,
    configLoaded: false,
    startupError: "",
    saveConflictId: null,
    practiceSaveError: "",
    pendingPracticeSave: null,
    pendingPracticeStateless: false,
  };

  // ---------------------------------------------------------------- fetch/poll

  async function api(path, body) {
    if (state.stateless && body !== undefined && path !== "/api/new" && !body.resume && state.snap?.resume) {
      body = { ...body, resume: state.snap.resume };
    }
    const init = body === undefined ? { credentials: "same-origin" } : {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    let response, data = null;
    try {
      response = await fetch(path, { ...init, signal: controller.signal });
      try { data = await response.json(); }
      catch (error) { if (error.name === "AbortError") throw error; }
    } catch (error) {
      if (error.name === "AbortError") throw new Error("The game server took too long. Please try again.");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok || (data && data.error && response.status >= 400)) {
      throw new Error((data && data.error) || `${response.status} ${response.statusText}`);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("The game server returned an invalid response. Please try again.");
    }
    return data;
  }

  function toast(text, bad = false) {
    const node = $("#toast");
    node.textContent = text;
    node.classList.toggle("bad", bad);
    node.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => node.classList.remove("show"), 3000);
  }

  function gameId() { return state.snap && state.snap.id; }

  function refreshInteractivePanels() {
    syncResetControls();
    if (!state.snap) { renderCoach(); return; }
    renderControls();
    renderHand();
    renderDice();
    renderTurnPill();
    renderEvaluation();
    renderCoach();
  }

  async function sendAction(index, clearMode = true, expectedType = null) {
    if (state.busy || state.starting || !state.snap || !state.snap.turn.humanTurn || state.snap.turn.over) return;
    const rev = state.snap.revision;
    const matched = (state.snap.actions || []).find((a) => a.index === index);
    if (!matched) return;
    const expType = expectedType || matched.type;
    const focusContainer = [$("#handPanel"), $("#controlsPanel")].find(panel => panel.contains(document.activeElement));
    const actionFocus = focusContainer && capturePickerFocus(focusContainer);
    state.busy = true;
    renderTurnPill();
    renderControls();
    renderDice();
    renderHand();
    renderCoach();
    try {
      const payload = { game: gameId(), index, revision: rev };
      if (expType) payload.expectedType = expType;
      const snap = await api("/api/action", payload);
      if (clearMode) state.mode = null;
      applySnapshot(snap);
    } catch (error) {
      toast(error.message, true);
    } finally {
      state.busy = false;
      refreshInteractivePanels();
      if (actionFocus && (!document.activeElement || document.activeElement === document.body || document.activeElement.isConnected === false)) {
        const turn = state.snap?.turn;
        const placement = ["PLAY_KNIGHT_CARD", "PLAY_ROAD_BUILDING"].includes(expType)
          && turn?.humanTurn && !turn.over && (turn.movingRobber || turn.roadBuilding);
        const targets = placement ? [...$("#board").querySelectorAll("[data-kind]")] : [];
        if (targets.length) {
          state.boardFocusPending = false;
          focusBoardTarget(targets.find(target => target.tabIndex === 0) || targets[0], targets);
        } else {
          restorePickerFocus(focusContainer, actionFocus);
          if (!document.activeElement || document.activeElement === document.body || document.activeElement.isConnected === false) {
            const next = modalFocusTargets($("#controlsPanel"))[0] || $("#newGameBtn");
            if (usableFocusTarget(next)) next.focus();
          }
        }
      }
    }
  }

  async function resignGame() {
    if (state.busy || state.starting || !state.snap || state.snap.turn.over) return;
    const match = state.snap.match || {};
    const msg = TRAINING ? "Finish this practice game? You can still review and download your decisions."
      : match.paired && match.leg === 1
      ? "Resign Game 1? This counts as a loss for Game 1 and moves you to Game 2 on the same board."
      : "Resign this game? This counts as a loss.";
    if (!window.confirm(msg)) return;
    state.busy = true;
    renderTurnPill();
    try {
      const snap = await api("/api/resign", { game: gameId() });
      applySnapshot(snap);
    } catch (error) {
      toast(error.message, true);
    } finally {
      state.busy = false;
      refreshInteractivePanels();
    }
  }

  // ---------------------------------------------------------------- auth & stats

  async function refreshMe() {
    try {
      const data = await api("/api/me");
      state.user = data.user || null;
      state.stats = data.stats || null;
    } catch (_) {
      state.user = null;
      state.stats = null;
    }
    renderAccountUI();
  }

  function renderAccountUI() {
    const btn = $("#accountBtn");
    const label = $("#accountBtnText");
    if (state.user) {
      const g = (state.stats && state.stats.games) || { wins: 0, losses: 0 };
      btn.classList.add("signed-in");
      label.textContent = `${state.user.username} (${g.wins}–${g.losses})`;
    } else {
      btn.classList.remove("signed-in");
      label.textContent = "Sign in";
    }
    if ($("#statsModal").classList.contains("open") && state.user) {
      renderStatsModal();
    }
    updateWinnerRecordBanner();
  }

  function setAuthMode(mode) {
    state.authMode = mode;
    for (const tab of $$("[data-auth-tab]")) {
      tab.classList.toggle("active", tab.dataset.authTab === mode);
    }
    const isReg = mode === "register";
    $("#authHeading").textContent = isReg ? "Create account" : "Sign in";
    $("#authSubmitBtn").textContent = isReg ? "Create account" : "Sign in";
    $("#authPassword").setAttribute("autocomplete", isReg ? "new-password" : "current-password");
    $("#authError").textContent = "";
  }

  function openAuthModal(mode = "login") {
    setAuthMode(mode);
    $("#authError").textContent = "";
    openLegacyModal("authModal");
    setTimeout(() => $("#authUsername").focus(), 40);
  }

  async function submitAuth(event) {
    event.preventDefault();
    const username = $("#authUsername").value.trim();
    const password = $("#authPassword").value;
    const endpoint = state.authMode === "register" ? "/api/register" : "/api/login";
    const btn = $("#authSubmitBtn");
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = state.authMode === "register" ? "Creating…" : "Signing in…";
    $("#authError").textContent = "";
    try {
      const data = await api(endpoint, { username, password });
      state.user = data.user;
      state.stats = data.stats;
      $("#authPassword").value = "";
      closeLegacyModal($("#authModal"));
      renderAccountUI();
      await resumeOrStartMatch();
    } catch (error) {
      $("#authError").textContent = error.message;
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }

  async function logout() {
    const oldId = gameId();
    try {
      await api("/api/logout", {});
    } catch (_) {}
    if (oldId) api("/api/close", { game: oldId }).catch(() => {});
    state.user = null;
    state.stats = null;
    state.snap = null;
    state.pendingMatch = null;
    state.winnerId = null;
    closeAllModals();
    renderAccountUI();
    openAuthModal("login");
  }

  async function openStatsModal() {
    if (!state.user) return openAuthModal("login");
    await refreshMe();
    renderStatsModal();
    openLegacyModal("statsModal");
  }

  function renderStatsModal() {
    if (!state.user) return;
    const stats = state.stats || {
      games: { wins: 0, losses: 0, total: 0, winRate: null },
      seat0: { wins: 0, losses: 0, total: 0 },
      seat1: { wins: 0, losses: 0, total: 0 },
      recentGames: [],
    };
    $("#statsUsername").textContent = state.user.username;
    const wr = stats.games.winRate != null ? `${Math.round(stats.games.winRate * 1000) / 10}%` : "—";
    $("#statsKpis").innerHTML = `
      <div class="kpi-card">
        <span>Record</span>
        <b>${stats.games.wins}–${stats.games.losses}</b>
        <small>${stats.games.total} game${stats.games.total === 1 ? "" : "s"}</small>
      </div>
      <div class="kpi-card">
        <span>Win rate</span>
        <b>${wr}</b>
        <small>vs Clairo</small>
      </div>
      <div class="kpi-card">
        <span>As Red</span>
        <b>${stats.seat0.wins}–${stats.seat0.losses}</b>
        <small>1st seat</small>
      </div>
      <div class="kpi-card">
        <span>As Blue</span>
        <b>${stats.seat1.wins}–${stats.seat1.losses}</b>
        <small>2nd seat</small>
      </div>`;

    const pendingBox = $("#statsPending");
    const pending = stats.pendingMatch || null;
    const playingPendingLeg2 = Boolean(
      pending && state.snap && state.snap.match
      && state.snap.match.id === pending.id
      && state.snap.match.leg === 2
      && !state.snap.turn.over
    );
    if (pendingBox) {
      if (pending && pending.leg1 && !playingPendingLeg2) {
        const l1 = pending.leg1;
        const l1Text = l1.humanWon ? "You won Game 1" : "Clairo won Game 1";
        pendingBox.innerHTML = `
          <div class="pending-match-banner">
            <div class="pending-match-copy">
              <b>Game 2 of 2 waiting</b>
              <span>${l1Text} (${l1.humanVp}–${l1.botVp}) · Same board, flipped seats</span>
            </div>
            <button type="button" class="primary" id="statsResumeLeg2Btn">Play Game 2</button>
          </div>`;
        $("#statsResumeLeg2Btn").onclick = () => playNextLeg({ matchId: pending.id });
      } else {
        pendingBox.innerHTML = "";
      }
    }

    const history = $("#statsHistory");
    const games = stats.recentGames || [];
    if (!games.length) {
      history.innerHTML = `<div class="empty-note">No completed games yet.</div>`;
      return;
    }
    history.innerHTML = games.map((g) => {
      const badgeClass = g.humanWon ? "badge-win" : "badge-loss";
      const badgeText = g.humanWon ? "Win" : "Loss";
      const seat = g.humanSeat === 0 ? "Red (1st)" : "Blue (2nd)";
      const when = new Date(g.finishedAt * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      const detail = `${seat}${g.resigned ? " · resigned" : ""}`;
      return `<div class="history-row">
        <span class="badge ${badgeClass}">${badgeText}</span>
        <div class="history-main">
          <div class="history-title">You ${g.humanVp} – ${g.botVp} Clairo</div>
          <div class="history-sub">${detail}</div>
        </div>
        <div><span class="muted" style="font-size:11px">${when}</span></div>
      </div>`;
    }).join("");
  }

  // ---------------------------------------------------------------- presets

  async function loadConfig() {
    try {
      const cfg = await api("/api/config");
      state.configLoaded = true;
      state.stateless = Boolean(cfg.stateless);
      state.presets = Array.isArray(cfg.presets) ? cfg.presets : [];
      renderPresetSelect();
    } catch (_) {}
  }

  function renderPresetSelect() {
    const sel = $("#presetSelect");
    if (!sel || !state.presets.length) return;
    sel.innerHTML = state.presets.map((p, idx) =>
      `<option value="${idx}" title="${escapeHtml(p.note || p.name)}">${escapeHtml(p.short || p.name)}</option>`
    ).join("");
    sel.value = String(state.selectedPreset);
  }

  function syncPresetFromSnap(snap) {
    if (!snap || !snap.config || !state.presets.length) return;
    const idx = state.presets.findIndex((p) => p.search === snap.config.search);
    if (idx >= 0) {
      state.selectedPreset = idx;
      const sel = $("#presetSelect");
      if (sel) sel.value = String(idx);
    }
  }

  function activePreset() {
    return state.presets[state.selectedPreset] || state.presets[0] || null;
  }

  // ---------------------------------------------------------------- match lifecycle

  function showLoadingBoard(message = "Setting up match…") {
    $("#turnPill").classList.remove("human", "bot", "over");
    document.body.classList.remove("your-turn");
    $("#turnPillText").textContent = message;
    $("#promptPanel").innerHTML = `
      <div class="prompt-top">
        <span class="prompt-kicker">Clairo · 1v1</span>
        <span class="prompt-sub">${TRAINING ? "Untimed practice" : "2-game paired board"}</span>
      </div>
      <div class="prompt-title">${escapeHtml(message)}</div>`;
    $("#controlsPanel").innerHTML = `<div class="dock-note"><span class="spin"></span> ${escapeHtml(message)}</div>`;
  }

  async function resumeOrStartMatch() {
    if (state.starting) return;
    if (!state.user) return openAuthModal("login");
    state.starting = true;
    showLoadingBoard("Loading game…");
    try {
      const data = await api("/api/active");
      state.pendingMatch = (data && data.pendingMatch) || null;
      if (data && data.game) {
        closeAllModals();
        state.winnerId = null;
        state.mode = null;
        state.discardNeed = -1;
        state.discardSelected = {};
        applySnapshot(data.game);
        return;
      }
      if (state.pendingMatch && state.pendingMatch.leg1) {
        closeAllModals();
        state.snap = null;
        state.winnerId = null;
        state.mode = null;
        state.discardNeed = -1;
        state.discardSelected = {};
        renderPendingMatch(state.pendingMatch);
        return;
      }
    } catch (_) {
      // Fall through to starting a new match if restore fails.
    } finally {
      state.starting = false;
      refreshInteractivePanels();
    }
    await startMatch();
  }

  async function startMatch(options = {}) {
    if (state.starting || state.busy) return false;
    if (!state.user && !TRAINING) return openAuthModal("login");
    state.starting = true;
    const oldId = gameId();
    const previous = state.snap;
    const fromReset = options.fromReset === true;
    let restoreOwnsLifecycle = false;
    state.startupError = "";
    state.practiceSaveError = "";
    syncResetControls();
    if (!fromReset) {
      closeAllModals();
      showLoadingBoard("Dealing board…");
    }
    try {
      const payload = TRAINING ? { training: true } : { paired: true };
      if (TRAINING && Number.isInteger(options.seed)) payload.seed = options.seed;
      const preset = activePreset();
      if (preset) {
        payload.search = preset.search;
        payload.opening = preset.opening;
      }
      if (oldId) payload.reuseBotFrom = oldId;
      const snap = await api("/api/new", payload);
      if (!validSnapshot(snap)) throw new Error("The game response was incomplete. Try again.");
      const publicReplay = publicReplayForSnapshot(snap);
      if (TRAINING && publicReplay && !fromReset && !previous) {
        let appearedSave = null, appearedRecord = null;
        try { appearedSave = localStorage.getItem("clairoPracticeSave"); } catch (_) {}
        try { appearedRecord = JSON.parse(appearedSave); } catch (_) {}
        if (appearedSave && (!validPracticeReplay(appearedRecord?.resume)
          || appearedRecord.resume.id !== snap.id || appearedRecord.resume.seed !== snap.resume.seed
          || appearedRecord.resume.actions.length > snap.resume.actions.length)) {
          // Another tab saved during the request; load it instead of replacing it.
          restoreOwnsLifecycle = true;
          state.starting = false;
          return await restorePracticeGame(appearedSave, true);
        }
      }
      state.pendingMatch = null;
      state.winnerId = null;
      state.mode = null;
      state.discardNeed = -1;
      state.discardSelected = {};
      closeAllModals();
      applySnapshot(snap);
      state.pendingPracticeSave = null;
      state.pendingPracticeStateless = false;
      state.startupError = "";
      if (TRAINING && !state.stateless) {
        try { localStorage.setItem("clairoPractice", snap.id); }
        catch (_) { state.practiceSaveError = "Browser saving is unavailable. Download your decisions before leaving."; toast(state.practiceSaveError, true); }
      }
      if (oldId && oldId !== snap.id) {
        api("/api/close", { game: oldId }).catch(() => {});
      }
      toast(TRAINING ? state.practiceSaveError || "Board ready." : "Game 1 of 2 — you play Red and go first.", TRAINING && Boolean(state.practiceSaveError));
      return true;
    } catch (error) {
      if (TRAINING && !fromReset && !previous) {
        let appearedSave = null, appearedRecord = null;
        try { appearedSave = localStorage.getItem("clairoPracticeSave"); appearedRecord = JSON.parse(appearedSave); } catch (_) {}
        if (validPracticeReplay(appearedRecord?.resume)) {
          restoreOwnsLifecycle = true;
          state.starting = false;
          return await restorePracticeGame(appearedSave, true);
        }
      }
      state.startupError = error.message;
      if (previous) renderAll();
      else $("#turnPillText").textContent = "Could not start match";
      if (fromReset) $("#resetError").textContent = `Couldn't reset. ${error.message}`;
      else toast(error.message, true);
      return false;
    } finally {
      if (!restoreOwnsLifecycle) {
        state.starting = false;
        // Snapshots render while starting is true; refresh their interactive state.
        refreshInteractivePanels();
        if (fromReset && state.startupError && $("#resetPane").open) {
          $(Number.isInteger(options.seed) ? "#restartBoardBtn" : "#freshBoardBtn").focus();
        } else if (fromReset && !state.startupError && (!document.activeElement || document.activeElement === document.body || document.activeElement.isConnected === false)) {
          const targets = state.snap?.turn.initial ? [...$("#board").querySelectorAll("[data-kind]")].filter(usableFocusTarget) : [];
          if (targets.length) focusBoardTarget(targets[0], targets);
          else restoreControlFocus(null);
        }
      }
    }
  }

  function resetBoardSeed() {
    const current = state.snap?.config?.seed;
    if (Number.isInteger(current) && current >= 0 && current < 2 ** 31) return current;
    try {
      const replay = JSON.parse(state.pendingPracticeSave)?.resume;
      if (validPracticeReplay(replay)) return replay.seed;
    } catch (_) {}
    return null;
  }

  function syncResetControls() {
    const disabled = state.starting || state.busy;
    $("#newGameBtn").disabled = disabled;
    const sameBoard = resetBoardSeed() !== null;
    $("#restartBoardBtn").hidden = !sameBoard;
    $("#restartBoardBtn").disabled = disabled || !sameBoard;
    $("#freshBoardBtn").disabled = disabled;
    $("#resetClose").disabled = state.starting;
    $("#resetCancel").disabled = state.starting;
    $("#resetPane").setAttribute("aria-busy", String(state.starting));
    $("#resetTitle").textContent = state.starting ? "Resetting game…" : "Reset game";
  }

  function closeResetPane() {
    if (!state.starting && $("#resetPane").open) $("#resetPane").close();
  }

  function openResetPane() {
    if (state.starting || state.busy) return;
    resetOpener = document.activeElement;
    closeAllModals();
    $("#resetError").textContent = "";
    $("#resetHelp").textContent = state.snap || state.pendingPracticeSave != null
      ? "Your game and review will be replaced."
      : "Start a fresh practice game.";
    syncResetControls();
    $("#resetPane").showModal();
  }

  async function requestNewMatch() {
    if (state.starting || state.busy) return;
    if (TRAINING) return openResetPane();
    if (!state.user && !TRAINING) return openAuthModal("login");
    if (state.snap && !state.snap.turn.over) {
      if (!window.confirm("Start a new match? The current unfinished game will not be recorded.")) {
        return;
      }
    } else if ((state.snap && state.snap.match && state.snap.match.canNextLeg) || state.pendingMatch) {
      if (!window.confirm("You have Game 2 of your paired match waiting (same board, flipped seats). Start a new match instead? You can still finish Game 2 later from Record.")) {
        return;
      }
    }
    await startMatch();
  }

  async function playNextLeg({ game = null, matchId = null } = {}) {
    if (state.busy || state.starting) return;
    state.busy = true;
    renderTurnPill();
    const btn = $("#nextLegBtn");
    const prevText = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spin"></span> Starting Game 2…`;
    }
    try {
      const payload = {};
      if (game) payload.game = game;
      if (matchId) payload.matchId = matchId;
      const snap = await api("/api/next-leg", payload);
      closeAllModals();
      state.pendingMatch = null;
      state.winnerId = null;
      state.mode = null;
      state.discardNeed = -1;
      state.discardSelected = {};
      applySnapshot(snap);
      const seatCopy = snap.humanSeat === 1 ? "Clairo goes first as Red." : "You go first as Red.";
      toast(`Game 2 of 2 — same board, seats flipped. ${seatCopy}`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      state.busy = false;
      refreshInteractivePanels();
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevText || "Play Game 2 (Flipped)";
      }
    }
  }

  // ---------------------------------------------------------------- snapshot

  function syncTimerFromSnap(snap) {
    const t = snap && snap.turn && snap.turn.timer;
    if (t && snap.turn.humanTurn && !snap.turn.over) {
      state.timerKind = t.kind;
      state.timerTotal = Number(t.total) || (t.kind === "roll" ? 20 : 60);
      state.timerEndsAt = performance.now() + Math.max(0, Number(t.remaining) || 0) * 1000;
    } else {
      state.timerKind = null;
      state.timerTotal = 0;
      state.timerEndsAt = 0;
    }
  }

  function validSnapshot(snap) {
    const validCounts = (counts, limit, exact = false) => counts == null || Array.isArray(counts)
      && (exact ? counts.length === limit : counts.length <= limit)
      && counts.every(count => Number.isInteger(count) && count >= 0);
    const validPlayer = player => player && typeof player === "object" && !Array.isArray(player)
      && typeof player.isBot === "boolean"
      && (player.isBot && player.color == null || ["red", "blue"].includes(player.color))
      && validCounts(player.resources, 5, true) && validCounts(player.devCards, 5);
    return Boolean(snap && typeof snap.id === "string" && Number.isInteger(snap.revision) && snap.revision >= 0
      && snap.turn && typeof snap.turn === "object" && snap.config && snap.board
      && Array.isArray(snap.board.tiles) && Array.isArray(snap.players) && snap.players.length === 2
      && snap.players.every(validPlayer) && snap.players.filter(player => player.isBot).length === 1
      && (!snap.turn.over || snap.players.every(player => ["red", "blue"].includes(player.color)))
      && Array.isArray(snap.actions) && snap.actions.every(action => action && typeof action === "object" && !Array.isArray(action)
        && Number.isInteger(action.index) && action.index >= 0 && typeof action.type === "string" && action.type.length > 0));
  }

  function validPracticeReplay(record) {
    return Boolean(record && typeof record === "object" && record.version === 1
      && typeof record.id === "string" && /^[a-f0-9]{32}$/.test(record.id)
      && Number.isInteger(record.seed) && record.seed >= 0 && record.seed < 2 ** 31
      && Array.isArray(record.actions) && record.actions.length <= 4096
      && record.actions.every(index => Number.isInteger(index) && index >= 0 && index < 1000)
      && (record.resigned === undefined || typeof record.resigned === "boolean"));
  }

  function savePracticeSnapshot(snap) {
    try {
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem("clairoPracticeSave") || "null"); } catch (_) {}
      const savedValid = validPracticeReplay(saved?.resume);
      const sameGame = savedValid && saved.resume.id === snap.id && saved.resume.seed === snap.resume.seed;
      let restoringId = null;
      try { restoringId = JSON.parse(state.pendingPracticeSave)?.resume?.id; } catch (_) {}
      const continuation = state.snap?.id === snap.id || restoringId === snap.id;
      const replacedElsewhere = savedValid && !sameGame && continuation;
      const diverged = sameGame && saved.resume.actions.some((index, position) =>
        position < snap.resume.actions.length && index !== snap.resume.actions[position]);
      const finishedElsewhere = sameGame && saved.resume.resigned === true && snap.resume.resigned !== true;
      if (replacedElsewhere || diverged || finishedElsewhere) {
        if (state.saveConflictId !== snap.id) {
          state.saveConflictId = snap.id;
          toast("Another tab changed this game. Reload or reset.", true);
        }
        return;
      }
      // A slower tab should not replace the more advanced replay of this game.
      if (sameGame && ((Number.isInteger(saved.revision) && saved.revision > snap.revision)
        || saved.resume.actions.length > snap.resume.actions.length)) return;
      localStorage.setItem("clairoPracticeSave", JSON.stringify({resume:snap.resume, revision:snap.revision,
        reviews:snap.coachReviews, events:snap.events}));
      state.saveConflictId = null;
      state.practiceSaveError = "";
    } catch (_) { state.practiceSaveError = "Browser saving is unavailable. Download your decisions before leaving."; toast(state.practiceSaveError, true); }
  }

  function savedReviews(value, maxRevision = Infinity) {
    const validMove = move => move && typeof move === "object" && typeof move.label === "string"
      && typeof move.type === "string" && Number.isFinite(move.preference) && move.preference >= 0 && move.preference <= 1
      && Number.isInteger(move.rank) && move.rank > 0;
    return Array.isArray(value) ? value.filter(review => review && Number.isInteger(review.revision) && review.revision >= 0 && review.revision <= maxRevision
      && Number.isInteger(review.turn) && review.turn > 0 && typeof review.matched === "boolean"
      && validMove(review.chosen) && validMove(review.recommended)).slice(-4096) : [];
  }

  function savedEvents(value) {
    return Array.isArray(value) ? value.filter(event => event && typeof event.text === "string"
      && typeof event.actor === "string").slice(-90) : [];
  }

  function syncTrainingLink() {
    if (!TRAINING) return;
    const link = $("#trainingLink");
    link.textContent = state.stateless ? "Source code" : "Play a match";
    link.href = state.stateless ? "https://github.com/zaifnatra/clairo" : "/";
    link.target = state.stateless ? "_blank" : "";
    link.rel = state.stateless ? "noopener" : "";
  }

  function publicReplayForSnapshot(snap) {
    const publicReplay = validPracticeReplay(snap.resume) && snap.resume.id === snap.id;
    if ((snap.resume != null || state.stateless) && !publicReplay) throw new Error("The practice replay was invalid. Try again.");
    return publicReplay;
  }

  function applySnapshot(snap) {
    if (!validSnapshot(snap)) throw new Error("The game response was incomplete. Try again.");
    if (state.snap?.id === snap.id && snap.revision < state.snap.revision) return;
    const publicReplay = publicReplayForSnapshot(snap);
    if (publicReplay) state.stateless = true;
    else if (!state.configLoaded && snap.training) state.stateless = false;
    syncTrainingLink();
    if (state.stateless && snap.resume) {
      const previous = state.snap?.id === snap.id ? state.snap : null;
      const reviews = new Map(savedReviews(previous?.coachReviews, snap.revision).map(r => [r.revision, r]));
      for (const review of savedReviews(snap.coachReviews, snap.revision)) reviews.set(review.revision, review);
      snap.coachReviews = [...reviews.values()].sort((a, b) => a.revision - b.revision);
      snap.events = previous?.revision === snap.revision ? savedEvents(previous.events)
        : [...savedEvents(previous?.events), ...savedEvents(snap.events)].slice(-90);
      savePracticeSnapshot(snap);
    }
    const changed = !state.snap || state.snap.id !== snap.id || state.snap.revision !== snap.revision;
    if (changed) {
      state.coachRequestToken = null;
      state.coachLoading = false;
      state.coach = null;
      state.coachHighlight = null;
      state.coachError = "";
    }
    const nowRobber = Boolean(snap.turn && snap.turn.humanTurn && snap.turn.movingRobber && !snap.turn.over);
    if (nowRobber && !state.wasMovingRobber) {
      // Brief touch-guard after rolling a 7 or playing Knight so stray double-taps / layout shifts
      // cannot accidentally place the robber on your own tile.
      state.robberReadyAt = performance.now() + 400;
    }
    state.wasMovingRobber = nowRobber;
    state.snap = snap;
    syncPresetFromSnap(snap);
    syncTimerFromSnap(snap);
    if (!changed) {
      renderTurnPill();
      renderTimer();
      return;
    }
    state.lastRevision = snap.revision;
    state.timerExpiredRev = -1;
    if (!snap.turn.humanTurn || snap.turn.over) {
      state.mode = null;
      closeLegacyModal($("#tradeModal"));
      closeLegacyModal($("#pickerModal"));
    }
    renderAll();
  }

  async function poll() {
    if (state.stateless) return;
    if (!state.snap || state.snap.turn.over || state.busy || state.starting || $("#authModal").classList.contains("open")) return;
    const id = gameId(), revision = state.snap.revision;
    try {
      const snap = await api(`/api/state?game=${encodeURIComponent(id)}`);
      if (gameId() !== id || state.snap.revision !== revision || state.busy || state.starting) return;
      applySnapshot(snap);
    } catch (error) {
      if (gameId() !== id || state.snap.revision !== revision || state.busy || state.starting) return;
      if (/gone away|404/.test(error.message)) {
        state.snap = null;
        if (TRAINING) startMatch();
        else if (state.user) resumeOrStartMatch();
      }
    }
  }

  function renderAll() {
    renderCoach();
    renderPlayers();
    renderDice();
    renderLog();
    renderBoard();
    renderHand();
    renderPrompt();
    renderControls();
    renderTurnPill();
    renderMatchPill();
    renderTimer();
    renderDiscard();
    renderWinner();
  }

  // ---------------------------------------------------------------- players / dice / log

  function renderPlayers() {
    const snap = state.snap;
    if (!snap) return;
    const active = snap.turn.currentSeat;
    $("#playersPanel").innerHTML = `
      <div class="players-list">
        ${snap.players.map((player) => {
          const palette = PLAYER[player.color] || PLAYER.red;
          const knights = (player.playedCards && player.playedCards[0]) || 0;
          const awards = [
            player.hasRoad ? `<span class="award"><svg><use href="#i-road"/></svg>Longest Road (${player.longestRoad})</span>` : "",
            player.hasArmy ? `<span class="award"><svg><use href="#i-crown"/></svg>Largest Army (${knights})</span>` : "",
          ].join("");
          const displayName = !player.isBot && state.user ? state.user.username : player.name;
          const initial = player.isBot ? "C" : (displayName[0] || "Y").toUpperCase();
          return `<div class="player-card ${player.color} ${player.seat === active ? "active" : ""}">
            <div class="avatar ${player.color}">${escapeHtml(initial)}</div>
            <div class="player-info">
              <div class="player-name">${escapeHtml(displayName)} <span class="tag">${escapeHtml(player.seatOrder)} · ${palette.name}</span></div>
              <div class="player-counters">
                <span class="p-stat" title="Resource cards"><svg><use href="#i-card"/></svg>${player.resourceCount}</span>
                <span class="p-stat" title="Development cards"><svg><use href="#i-vp"/></svg>${player.devCount}</span>
                <span class="p-stat ${player.hasArmy ? "highlight" : ""}" title="Knights played"><svg><use href="#i-knight"/></svg>${knights}</span>
                <span class="p-stat ${player.hasRoad ? "highlight" : ""}" title="Longest road"><svg><use href="#i-road"/></svg>${player.longestRoad}</span>
              </div>
              ${awards ? `<div class="awards">${awards}</div>` : ""}
            </div>
            <div class="player-vp"><b>${player.vp}</b><span>/ 15 VP</span></div>
          </div>`;
        }).join("")}
      </div>`;
  }

  const DIE_PIPS = {
    1: [0, 0, 0, 0, 1, 0, 0, 0, 0],
    2: [1, 0, 0, 0, 0, 0, 0, 0, 1],
    3: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    4: [1, 0, 1, 0, 0, 0, 1, 0, 1],
    5: [1, 0, 1, 0, 1, 0, 1, 0, 1],
    6: [1, 0, 1, 1, 0, 1, 1, 0, 1],
  };

  function splitDicePair(total, seed) {
    if (total == null || total < 2 || total > 12) return [3, 4];
    const pairs = [];
    for (let a = 1; a <= 6; a += 1) {
      const b = total - a;
      if (b >= 1 && b <= 6) pairs.push([a, b]);
    }
    return pairs[Math.abs(seed || 0) % pairs.length] || [3, 4];
  }

  function renderDieFace(value, isSeven, idle = false) {
    const mask = DIE_PIPS[value] || DIE_PIPS[1];
    return `<div class="die-cube${isSeven ? " seven" : ""}${idle ? " idle" : ""}">${mask.map((on) =>
      `<span class="die-pip${on ? "" : " off"}"></span>`).join("")}</div>`;
  }

  function renderDice() {
    const snap = state.snap;
    if (!snap) return;
    const dock = $("#dicePanel");
    const total = snap.turn.dice;
    const roll = snap.turn.humanTurn && !snap.turn.over && !state.busy ? actionOf("ROLL") : null;
    const [d1, d2] = splitDicePair(total, snap.turn.rawTurns);
    const isSeven = total === 7;
    const hot = total === 6 || total === 8 || total === 7;
    dock.classList.toggle("clickable", Boolean(roll));
    dock.title = roll ? "Tap to roll dice (Space)" : (total != null ? `Last roll: ${total}` : "Dice");
    dock.onclick = roll ? () => sendAction(roll.index, true, "ROLL") : null;
    dock.innerHTML = `
      ${total == null ? renderDieFace(5, false, true) + renderDieFace(2, false, true) : renderDieFace(d1, isSeven) + renderDieFace(d2, isSeven)}
      <div class="dice-sum-badge">
        <span>${roll ? "Roll" : "Last"}</span>
        <b class="${hot ? "hot" : ""}">${total == null ? "—" : total}</b>
      </div>`;
  }

  function renderLogCards(cards) {
    if (!Array.isArray(cards) || !cards.length) return "";
    return `<span class="log-cards">${cards.map((res) => {
      const palette = RESOURCES.includes(res) ? RES[res] : null;
      if (!palette) return "";
      return `<span class="log-card" style="background:${palette.lo}" title="${palette.name}"><svg><use href="#${palette.icon}"/></svg></span>`;
    }).join("")}</span>`;
  }

  function renderLog() {
    const snap = state.snap;
    if (!snap) return;
    const human = snap.players.find((p) => !p.isBot);
    const bot = snap.players.find((p) => p.isBot);
    const humanColor = human ? human.color : "red";
    const botColor = bot ? bot.color : "blue";
    const humanMark = state.user ? state.user.username[0].toUpperCase() : "Y";
    const log = $("#log");
    const events = snap.events.slice(-80);
    log.innerHTML = events.map((event) => {
      const actor = event.actor || "game";
      const cls = actor === "human" ? `human-${humanColor}` : actor === "bot" ? `bot-${botColor}` : actor;
      const mark = actor === "human" ? humanMark : actor === "bot" ? "C" : actor === "error" ? "!" : "•";
      let body = escapeHtml(event.text);
      if (event.give && event.get) {
        body += ` ${renderLogCards(event.give)}<span class="log-arrow">→</span>${renderLogCards(event.get)}`;
      } else if (event.cards) {
        body += ` ${renderLogCards(event.cards)}`;
      }
      return `<div class="log-row"><span class="log-mark ${escapeHtml(cls)}">${escapeHtml(mark)}</span><span class="log-text">${body}</span></div>`;
    }).join("");
    log.scrollTop = log.scrollHeight;
  }

  // ---------------------------------------------------------------- board

  function tileCenter(coord) {
    const [q, r] = coord;
    return { x: SQRT3 * (q + r / 2), y: 1.5 * r };
  }

  function vertex(center, index) {
    const angle = (30 - index * 60) * Math.PI / 180;
    return { x: center.x + Math.cos(angle), y: center.y + Math.sin(angle) };
  }

  function edgeKey(edge) { return `${edge[0]}-${edge[1]}`; }

  function coordKey(coord) { return coord.join(","); }

  function computeBoard(board) {
    const land = board.tiles.filter((tile) => tile.kind === "land");
    const centers = new Map();
    const nodeAcc = new Map();
    const tiles = [];
    for (const tile of land) {
      const center = tileCenter(tile.coord);
      centers.set(coordKey(tile.coord), center);
      const corners = tile.nodes.map((_, index) => vertex(center, index));
      tile.nodes.forEach((node, index) => {
        const point = corners[index];
        const acc = nodeAcc.get(node) || { x: 0, y: 0, n: 0 };
        acc.x += point.x; acc.y += point.y; acc.n += 1;
        nodeAcc.set(node, acc);
      });
      tiles.push({ tile, center, corners });
    }
    const nodes = new Map();
    for (const [id, acc] of nodeAcc) nodes.set(id, { x: acc.x / acc.n, y: acc.y / acc.n });
    const edges = new Map();
    for (const edge of board.edges) {
      const a = nodes.get(edge[0]), b = nodes.get(edge[1]);
      if (a && b) edges.set(edgeKey(edge), { a, b, edge });
    }
    const ports = board.ports.map((port) => {
      const center = tileCenter(port.coord);
      const a = nodes.get(port.edge[0]), b = nodes.get(port.edge[1]);
      if (!a || !b) return null;
      const coast = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const dx = center.x - coast.x, dy = center.y - coast.y;
      const length = Math.hypot(dx, dy) || 1;
      const outward = { x: dx / length, y: dy / length };
      const point = { x: coast.x + outward.x * 0.96, y: coast.y + outward.y * 0.96 };
      return { ...port, center, a, b, coast, point, outward };
    }).filter(Boolean);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const { center } of tiles) {
      minX = Math.min(minX, center.x - 1.24); maxX = Math.max(maxX, center.x + 1.24);
      minY = Math.min(minY, center.y - 1.24); maxY = Math.max(maxY, center.y + 1.24);
    }
    for (const port of ports) {
      minX = Math.min(minX, port.point.x - .52); maxX = Math.max(maxX, port.point.x + .52);
      minY = Math.min(minY, port.point.y - .52); maxY = Math.max(maxY, port.point.y + .52);
    }
    const pad = TRAINING ? 0.65 : 0.28;
    return { tiles, nodes, edges, ports, centers, minX: minX - pad, minY: minY - pad,
             width: maxX - minX + pad * 2, height: maxY - minY + pad * 2 };
  }

  function svgElement(tag, attrs = {}, inner = "") {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value != null) node.setAttribute(key, value);
    }
    if (inner) node.innerHTML = inner;
    return node;
  }

  function pointsAttr(points) {
    return points.map((point) => `${round(point.x)},${round(point.y)}`).join(" ");
  }

  function round(value) { return Math.round(value * 10000) / 10000; }

  // Original vector terrain, kept sharp at every board size.
  function terrainPatterns() {
    const hills = '<path d="M-10 52 Q18 25 46 47 T110 38 M-10 72 Q23 43 56 63 T110 53 M-10 91 Q23 67 54 82 T110 73" fill="none" stroke="#f3ecd6" stroke-opacity=".22" stroke-width="1.2"/>';
    const trees = [[15,27,12],[35,17,16],[58,29,12],[76,15,17],[89,43,13],[23,63,16],[49,55,18],[70,74,16],[9,88,17],[39,93,16]].map(([x,y,h]) => `<path d="M${x} ${y-h}l${h*.42} ${h*.7}h-${h*.2}l${h*.3} ${h*.5}h-${h*1.04}l${h*.3}-${h*.5}h-${h*.2}Z" fill="#233f30" opacity=".65"/><path d="M${x} ${y-h}v${h*1.3}" stroke="#bcc3a0" stroke-opacity=".25" stroke-width=".8"/>`).join('');
    const fields = Array.from({length:13},(_,i)=>`<path d="M${-35+i*11} 110L${15+i*7} -10" stroke="${i%2 ? '#866b35' : '#f5df9c'}" stroke-opacity=".38" stroke-width="2"/>`).join('');
    const scenes = {
      wood: hills + trees,
      wheat: fields + '<path d="M0 38Q45 53 100 28M0 78Q50 91 100 62" fill="none" stroke="#a08447" stroke-width="3"/>',
      sheep: hills + '<path d="M-5 80Q32 12 105 20M-5 91Q42 31 105 38" fill="none" stroke="#496845" stroke-opacity=".24" stroke-width="13"/>' + [[24,34],[72,61],[38,82]].map(([x,y])=>`<ellipse cx="${x}" cy="${y}" rx="3.5" ry="2.3" fill="#eee9d8"/><circle cx="${x+3.5}" cy="${y+.5}" r="1.1" fill="#484e3a"/>`).join(''),
      ore: '<path d="M-10 80L27 11 52 61 75 3 112 81Z" fill="#59696b"/><path d="M27 11L23 49 5 80H52ZM75 3L69 47 51 81H112Z" fill="#7e8c89"/><path d="M27 11L39 35 29 30 23 37 16 32ZM75 3L89 32 77 24 69 33 60 30Z" fill="#d4d6c8"/><path d="M-10 94L20 62 52 97 82 55 111 95" fill="#687976"/>',
      brick: '<path d="M-5 32L25 19 59 29 85 10 105 24V50L69 65 28 48-5 59Z" fill="#81513c" opacity=".6"/><path d="M-5 59L28 48 69 65 105 50M-5 68L30 58 69 75 105 60M-5 79L28 68 70 87 105 73" fill="none" stroke="#e0b08a" stroke-width="3" stroke-opacity=".6"/>',
      desert: '<path d="M-10 39Q20 12 53 42T110 35M-10 66Q20 39 53 69T110 62M-10 93Q20 66 53 96T110 89" fill="none" stroke="#947c53" stroke-opacity=".3" stroke-width="2"/>',
    };
    return Object.entries(scenes).map(([key, scene]) => `<pattern id="terrain-${key}" width="1" height="1" viewBox="0 0 100 100" preserveAspectRatio="none">${scene}</pattern>`).join('');
  }

  function renderBoard() {
    const snap = state.snap;
    if (!snap) return;
    const board = snap.board;
    const geo = computeBoard(board);
    state.board = geo;
    const svg = $("#board");
    const restoreFocus = svg.contains(document.activeElement);
    const focusedKey = restoreFocus ? boardTargetKey(document.activeElement.closest("[data-kind]")) : "";
    svg.setAttribute("viewBox", `${geo.minX} ${geo.minY} ${geo.width} ${geo.height}`);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.innerHTML = "";

    const defs = svgElement("defs");
    defs.innerHTML = `
      ${TRAINING ? terrainPatterns() : ""}
      <linearGradient id="tileShine" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#ffffff" stop-opacity=".24"/>
        <stop offset=".52" stop-color="#ffffff" stop-opacity=".03"/>
        <stop offset="1" stop-color="#000000" stop-opacity=".1"/>
      </linearGradient>
      <radialGradient id="robberGlow">
        <stop offset="0" stop-color="#0b0d10" stop-opacity=".34"/>
        <stop offset="1" stop-color="#0b0d10" stop-opacity="0"/>
      </radialGradient>
      ${Object.entries(RES).map(([key, palette]) => `<linearGradient id="g-${key}" x1="0" y1="0" x2=".2" y2="1">
        <stop offset="0" stop-color="${palette.hi}"/><stop offset="1" stop-color="${palette.lo}"/>
      </linearGradient>`).join("")}`;
    svg.append(defs);

    const coastLayer = svgElement("g");
    const portLayer = svgElement("g");
    const tileLayer = svgElement("g");
    const numberLayer = svgElement("g");
    const roadLayer = svgElement("g");
    const buildingLayer = svgElement("g");
    const robberLayer = svgElement("g");
    const human = snap.players.find((p) => !p.isBot);
    const humanPalette = PLAYER[(human && human.color) || "red"] || PLAYER.red;
    const hitLayer = svgElement("g", { style: `--target-color:${humanPalette.hi}` });

    // Colonist.io shallow-water turquoise halo + warm sandy beach coastline
    const scalePts = (center, corners, s) => corners.map((p) => ({
      x: center.x + (p.x - center.x) * s,
      y: center.y + (p.y - center.y) * s,
    }));
    for (const { center, corners } of geo.tiles) {
      coastLayer.append(svgElement("polygon", {
        class: "island-shallows", points: pointsAttr(scalePts(center, corners, 1.24)),
      }));
    }
    for (const { center, corners } of geo.tiles) {
      coastLayer.append(svgElement("polygon", {
        class: "island-sand", points: pointsAttr(scalePts(center, corners, 1.115)),
      }));
    }

    const robberKey = board.robber ? coordKey(board.robber) : null;

    for (const { tile, center, corners } of geo.tiles) {
      const resource = tile.resource || "desert";
      const group = svgElement("g");
      group.append(svgElement("polygon", {
        class: "hex", points: pointsAttr(corners),
        fill: `url(#g-${resource})`, "data-tile": coordKey(tile.coord),
      }));
      group.append(svgElement("polygon", {
        class: "hex-shine", points: pointsAttr(scalePts(center, corners, .93)),
      }));
      group.append(svgElement("polygon", {
        class: "hex-inner-ring", points: pointsAttr(scalePts(center, corners, .955)),
      }));
      if (TRAINING) {
        group.append(svgElement("polygon", {
          class: "terrain-detail", points: pointsAttr(scalePts(center, corners, .97)),
          fill: `url(#terrain-${resource})`,
        }));
        group.append(svgElement("use", {
          href: `#${RES[resource].icon}`, class: `terrain-resource-mark terrain-${resource}`,
          x: center.x - .22, y: center.y - .67, width: .44, height: .44,
        }));
      } else {
      const sceneSize = 1.48;
      group.append(svgElement("use", {
        href: `#tile-${resource}`, class: "hex-scene",
        x: round(center.x - sceneSize / 2), y: round(center.y - sceneSize * .56),
        width: sceneSize, height: sceneSize,
      }));
      }
      tileLayer.append(group);

      if (tile.number != null) {
        const hot = tile.number === 6 || tile.number === 8;
        const robbed = robberKey === coordKey(tile.coord);
        const rolled = snap.turn.dice != null && snap.turn.dice !== 7 && tile.number === snap.turn.dice && !robbed;
        const number = svgElement("g", {
          class: `number-token${hot ? " hot" : ""}${robbed ? " robbed" : ""}${rolled ? " rolled" : ""}`,
          transform: `translate(${round(center.x)} ${round(center.y + .14)})`,
        });
        number.append(svgElement("circle", { class: "chit-bg", cx: 0, cy: 0, r: .345 }));
        number.append(svgElement("circle", { class: "chit-ring", cx: 0, cy: 0, r: .31 }));
        const text = svgElement("text", { x: 0, y: 7, transform: "scale(0.01)" });
        text.textContent = String(tile.number);
        number.append(text);
        const pips = 6 - Math.abs(7 - tile.number);
        for (let i = 0; i < pips; i += 1) {
          const x = (i - (pips - 1) / 2) * .055;
          number.append(svgElement("circle", { class: "pip", cx: round(x), cy: .205, r: .022 }));
        }
        numberLayer.append(number);
      }
    }

    // Colonist.io Twin-Pier Ports connecting directly to the exact 2 coastal vertices
    for (const port of geo.ports) {
      const group = svgElement("g", { class: "port" });
      for (const v of [port.a, port.b]) {
        group.append(svgElement("line", {
          class: "port-pier-shadow",
          x1: round(v.x), y1: round(v.y), x2: round(port.point.x), y2: round(port.point.y),
        }));
        group.append(svgElement("line", {
          class: "port-pier",
          x1: round(v.x), y1: round(v.y), x2: round(port.point.x), y2: round(port.point.y),
        }));
        group.append(svgElement("line", {
          class: "port-pier-hi",
          x1: round(v.x), y1: round(v.y), x2: round(port.point.x), y2: round(port.point.y),
        }));
      }
      const coin = svgElement("g", {
        class: "port-coin",
        transform: `translate(${round(port.point.x)} ${round(port.point.y)})`,
      });
      coin.append(svgElement("circle", { class: "port-shadow", cx: 0, cy: .05, r: .42 }));
      coin.append(svgElement("circle", { class: "port-outer", cx: 0, cy: 0, r: .41 }));
      coin.append(svgElement("circle", { class: "port-rim", cx: 0, cy: 0, r: .36 }));
      const label = svgElement("text", {
        class: port.resource ? "port-label" : "port-label port-any",
        x: 0, y: port.resource ? -7 : 0, transform: "scale(0.01)",
      });
      label.textContent = port.resource ? RES[port.resource].name.toUpperCase() : "?";
      coin.append(label);
      const title = svgElement("title");
      title.textContent = port.resource
        ? `Trade ${port.rate} ${RES[port.resource].name.toLowerCase()} for 1 resource`
        : `Trade ${port.rate} of any one resource for 1 resource`;
      group.append(title);
      const text = svgElement("text", { x: 0, y: 24, transform: "scale(0.01)" });
      text.textContent = `${port.rate}:1`;
      coin.append(text);
      group.append(coin);
      portLayer.append(group);
    }

    // Crisp Colonist beveled roads
    for (const [key, color] of Object.entries(board.roads)) {
      const edge = geo.edges.get(key);
      if (!edge) continue;
      const palette = PLAYER[color] || PLAYER.red;
      roadLayer.append(svgElement("line", {
        class: "road-outline", x1: round(edge.a.x), y1: round(edge.a.y),
        x2: round(edge.b.x), y2: round(edge.b.y),
      }));
      roadLayer.append(svgElement("line", {
        class: "road-body", stroke: palette.hi,
        x1: round(edge.a.x), y1: round(edge.a.y), x2: round(edge.b.x), y2: round(edge.b.y),
      }));
      roadLayer.append(svgElement("line", {
        class: "road-sheen",
        x1: round(edge.a.x), y1: round(edge.a.y), x2: round(edge.b.x), y2: round(edge.b.y),
      }));
    }

    // Crisp Colonist settlements & cities
    for (const [nodeText, building] of Object.entries(board.buildings)) {
      const point = geo.nodes.get(Number(nodeText));
      if (!point) continue;
      const palette = PLAYER[building.color] || PLAYER.red;
      const city = building.kind === "city";
      const group = svgElement("g", {
        class: "building-group",
        transform: `translate(${round(point.x)} ${round(point.y)}) scale(1.26)`,
      });
      if (city) {
        group.append(svgElement("path", {
          class: "building-stroke",
          d: "M-.22 .15 L-.22 -.10 L-.07 -.23 L.07 -.10 L.07 -.02 L.22 -.02 L.22 .15 Z",
          fill: palette.hi,
        }));
        group.append(svgElement("path", {
          d: "M.06 .14 L.06 -.01 L.21 -.01 L.21 .14 Z",
          fill: palette.lo, opacity: .45,
        }));
        group.append(svgElement("rect", {
          x: -.11, y: -.06, width: .07, height: .09, rx: .015, fill: "#ffffff", opacity: .45,
        }));
        group.append(svgElement("rect", {
          x: .10, y: .03, width: .065, height: .07, rx: .012, fill: "#ffffff", opacity: .4,
        }));
      } else {
        group.append(svgElement("path", {
          class: "building-stroke",
          d: "M-.16 .14 L-.16 -.07 L0 -.21 L.16 -.07 L.16 .14 Z",
          fill: palette.hi,
        }));
        group.append(svgElement("path", {
          d: "M0 -.19 L.145 -.065 L.145 .125 L0 .125 Z",
          fill: palette.lo, opacity: .32,
        }));
        group.append(svgElement("rect", {
          x: -.042, y: .015, width: .084, height: .115, rx: .015, fill: "#ffffff", opacity: .38,
        }));
      }
      buildingLayer.append(group);
    }

    if (board.robber) {
      const center = geo.centers.get(coordKey(board.robber));
      if (center) {
        const group = svgElement("g", { transform: `translate(${round(center.x)} ${round(center.y + .06)})` });
        group.append(svgElement("ellipse", { class: "robber-base", cx: 0, cy: .20, rx: .24, ry: .09 }));
        group.append(svgElement("use", {
          href: "#i-pawn", class: "robber-piece",
          x: -.34, y: -.46, width: .68, height: .68,
        }));
        robberLayer.append(group);
      }
    }

    const turn = snap.turn;
    const targets = snap.targets || { settlements: [], cities: [], roads: [], robber: [] };
    const initial = turn.initial && turn.humanTurn;
    const showSettlements = initial ? turn.phase === "BUILD_INITIAL_SETTLEMENT"
      : turn.humanTurn && state.mode === "settlement";
    const showCities = turn.humanTurn && state.mode === "city";
    const showRoads = initial ? turn.phase === "BUILD_INITIAL_ROAD"
      : turn.humanTurn && (state.mode === "road" || turn.roadBuilding);
    const nodeTargets = showSettlements ? targets.settlements : showCities ? targets.cities : [];
    for (const node of nodeTargets) {
      const point = geo.nodes.get(node);
      if (!point) continue;
      const group = svgElement("g", { class: "legal-node" });
      const r = showCities ? .19 : .145;
      group.append(svgElement("circle", { class: "placement-ring", cx: round(point.x), cy: round(point.y), r: r + .07 }));
      group.append(svgElement("circle", { class: "halo-outer", cx: round(point.x), cy: round(point.y), r }));
      group.append(svgElement("circle", { class: "halo-core", cx: round(point.x), cy: round(point.y), r: round(r * .56) }));
      group.append(svgElement("circle", {
        class: "hit hit-node", cx: round(point.x), cy: round(point.y), r: .28,
        "data-kind": "node", "data-node": node, role: "button", tabindex: "-1",
        "aria-label": `${showCities ? "Upgrade settlement" : "Place settlement"} at intersection ${node}`,
      }));
      hitLayer.append(group);
    }
    if (showRoads) {
      for (const edge of targets.roads) {
        const line = geo.edges.get(edgeKey(edge));
        if (!line) continue;
        const group = svgElement("g", { class: "legal-edge" });
        group.append(svgElement("line", {
          class: "edge-glow", x1: round(line.a.x), y1: round(line.a.y),
          x2: round(line.b.x), y2: round(line.b.y),
        }));
        group.append(svgElement("line", {
          class: "edge-inner", x1: round(line.a.x), y1: round(line.a.y),
          x2: round(line.b.x), y2: round(line.b.y),
        }));
        group.append(svgElement("line", {
          class: "hit hit-edge", x1: round(line.a.x), y1: round(line.a.y),
          x2: round(line.b.x), y2: round(line.b.y),
          "data-kind": "edge", "data-edge": `${edge[0]}-${edge[1]}`, role: "button", tabindex: "-1",
          "aria-label": `Place road between intersections ${edge[0]} and ${edge[1]}`,
        }));
        hitLayer.append(group);
      }
    }
    if (turn.humanTurn && turn.movingRobber) {
      const legalRobberKeys = new Set(targets.robber.map((t) => coordKey(t.coordinate)));
      for (const { tile, corners } of geo.tiles) {
        if (!legalRobberKeys.has(coordKey(tile.coord))) {
          hitLayer.append(svgElement("polygon", {
            class: "robber-blocked-scrim",
            points: pointsAttr(corners),
          }));
        }
      }
      const humanColor = human && human.color;
      for (const target of targets.robber) {
        const key = coordKey(target.coordinate);
        const entry = geo.tiles.find((t) => coordKey(t.tile.coord) === key);
        if (!entry) continue;
        const { center, corners } = entry;
        const canSteal = target.victimIndex != null;
        const touchesHuman = Boolean(
          humanColor && (entry.tile.nodes || []).some((nid) => {
            const b = board.buildings[String(nid)];
            return b && b.color === humanColor;
          })
        );
        const selfOnly = touchesHuman && !canSteal;
        const group = svgElement("g", {
          class: `hit robber-target${canSteal ? " steal" : selfOnly ? " self-block" : ""}`,
          "data-kind": "hex", role: "button", tabindex: "-1",
          "aria-label": `Move robber to ${entry.tile.number || "desert"} ${entry.tile.resource || ""} at ${target.coordinate.join(", ")}`,
          "data-key": key,
          "data-index": target.victimIndex ?? target.noVictimIndex,
        });
        const inset = corners.map((p) => ({
          x: center.x + (p.x - center.x) * 0.94,
          y: center.y + (p.y - center.y) * 0.94,
        }));
        group.append(svgElement("polygon", {
          class: "robber-hex-fill",
          points: pointsAttr(inset),
        }));
        const badgeY = entry.tile.number != null ? center.y - 0.44 : center.y;
        const badge = svgElement("g", {
          class: "robber-badge",
          transform: `translate(${round(center.x)} ${round(badgeY)})`,
        });
        badge.append(svgElement("circle", { cx: 0, cy: 0, r: 0.225 }));
        badge.append(svgElement("use", {
          href: "#i-pawn",
          x: -0.145,
          y: -0.16,
          width: 0.29,
          height: 0.29,
        }));
        group.append(badge);
        hitLayer.append(group);
      }
    }

    svg.append(coastLayer, portLayer, tileLayer, numberLayer, roadLayer, buildingLayer, robberLayer, hitLayer);
    renderCoachHighlight(svg, geo);
    renderIntersectionIds(svg, geo);
    syncBoardTargetFocus(svg, focusedKey, restoreFocus);
  }

  function renderIntersectionIds(svg, geo) {
    if (!state.showIntersectionIds) return;
    const layer = svgElement("g", { class: "intersection-ids", "pointer-events": "none", "aria-hidden": "true" });
    for (const [id, point] of geo.nodes) {
      const label = svgElement("g", { class: "intersection-id", "data-intersection-id": id,
        transform: `translate(${round(point.x)} ${round(point.y - .35)})` });
      label.append(svgElement("rect", { x: -.29, y: -.15, width: .58, height: .30, rx: .05 }));
      const text = svgElement("text", { x: 0, y: .065, "text-anchor": "middle" });
      text.textContent = `#${id}`;
      label.append(text);
      layer.append(label);
    }
    svg.append(layer);
  }

  function setIntersectionIds(show) {
    state.showIntersectionIds = Boolean(show);
    $("#intersectionIdsBtn").setAttribute("aria-pressed", String(state.showIntersectionIds));
    $("#intersectionIdsHelp").classList.toggle("hidden", !state.showIntersectionIds);
    renderBoard();
  }

  // ---------------------------------------------------------------- practice coach

  async function requestHint() {
    if (state.coachLoading || state.busy || state.starting || !state.snap || !state.snap.turn.humanTurn || state.snap.turn.over) return;
    const id = gameId(), revision = state.snap.revision;
    const requestToken = {};
    state.coachRequestToken = requestToken;
    state.coachLoading = true;
    state.coachError = "";
    renderCoach();
    try {
      const result = await api("/api/coach", { game: id, revision });
      if (state.coachRequestToken === requestToken && gameId() === id && state.snap.revision === revision) {
        state.coach = result;
        state.coachHighlight = result.choices[0];
        renderBoard();
      }
    } catch (error) {
      if (state.coachRequestToken === requestToken && gameId() === id && state.snap.revision === revision) state.coachError = error.message;
    } finally {
      if (state.coachRequestToken === requestToken) {
        state.coachRequestToken = null;
        state.coachLoading = false;
        renderCoach();
      }
    }
  }

  function reviewMoveLabel(move) {
    if (!move || typeof move.label !== "string") return "Move unavailable";
    if (["BUILD_SETTLEMENT", "BUILD_CITY"].includes(move.type) && Number.isInteger(move.value)) {
      return `${move.type === "BUILD_CITY" ? "City" : "Settlement"} at #${move.value}`;
    }
    if (move.type === "BUILD_ROAD" && Array.isArray(move.value) && move.value.length === 2) {
      return `Road between #${move.value[0]} and #${move.value[1]}`;
    }
    if (move.type === "MOVE_ROBBER" && state.board && Array.isArray(move.value?.coordinate)) {
      const tile = state.board.tiles.find(t => coordKey(t.tile.coord) === coordKey(move.value.coordinate));
      if (tile) {
        const rows = [...new Set(state.board.tiles.map(t => t.center.y))].sort((a, b) => a - b);
        const across = state.board.tiles.filter(t => t.center.y === tile.center.y).sort((a, b) => a.center.x - b.center.x);
        return `Robber to ${tile.tile.number || "desert"} ${tile.tile.resource || ""} · row ${rows.indexOf(tile.center.y) + 1}, tile ${across.indexOf(tile) + 1}`;
      }
    }
    return move.label.replace("Placed settlement at intersection ", "Settlement at ")
      .replace("Built settlement at intersection ", "Settlement at ")
      .replace("Placed road ", "Road ").replace("Built road ", "Road ")
      .replace("Moved robber to ", "Robber to ").replace("Move robber to ", "Robber to ")
      .replace("Ended turn", "End turn");
  }

  function reviewFact(move) {
    const fact = typeof move?.fact === "string" ? move.fact.trim() : "";
    return fact ? fact.split(". ")[0].replace(/\.$/, "") + "." : "";
  }

  let reviewOpener = null;

  function openDecisionReview(opener) {
    reviewOpener = opener && typeof opener.focus === "function" ? opener : document.activeElement;
    const reviews = savedReviews(state.snap?.coachReviews, state.snap?.revision);
    const matched = reviews.filter(r => r.matched).length;
    $("#reviewSummary").textContent = `${reviews.length} ${reviews.length === 1 ? "decision" : "decisions"} · ${matched} matched Clairo`;
    $("#reviewDownload").disabled = !reviews.length;
    $("#reviewList").innerHTML = reviews.length ? [...reviews].reverse().map(r => `
      <details class="decision-row">
        <summary>
          <span class="decision-turn">Turn ${r.turn}</span>
          <span class="decision-move">${escapeHtml(reviewMoveLabel(r.chosen))}</span>
          <span class="decision-result ${r.matched ? "matched" : "alternative"}">${r.matched ? "Matched" : "Different"}</span>
        </summary>
        <div class="decision-comparison">
          <section><h3>Your move</h3><p class="decision-action">${escapeHtml(reviewMoveLabel(r.chosen))}</p>
            <p class="decision-preference">Clairo's rank: ${r.chosen.rank} · Preference: ${(r.chosen.preference * 100).toFixed(1)}%</p>
            <p>${escapeHtml(reviewFact(r.chosen))}</p></section>
          <section><h3>Clairo's suggestion</h3><p class="decision-action">${escapeHtml(reviewMoveLabel(r.recommended))}</p>
            <p class="decision-preference">Preference: ${(r.recommended.preference * 100).toFixed(1)}%</p>
            <p>${r.matched ? "You chose the model's top suggestion." : escapeHtml(reviewFact(r.recommended))}</p></section>
        </div>
      </details>`).join("") : `<p class="review-empty">${state.snap?.turn.over
        ? "No decisions were recorded." : "No decisions yet. Play a move to start your review."}</p>`;
    $("#reviewPane").showModal();
  }

  function downloadDecisionReview() {
    const snap = state.snap;
    if (!snap) return;
    const blob = new Blob([JSON.stringify({ seed: snap.config.seed, rules: "Clairo 1v1, 15 VP",
      model: "Clairo by jho925", source: "https://github.com/jho925/clairo",
      site: "https://clairo-trainer.vercel.app/train",
      note: "Policy preferences, not move-value grades", reviews: savedReviews(snap.coachReviews, snap.revision) }, null, 2)], {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url;
    a.download = `clairo-practice-${snap.config.seed}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderCoach() {
    if (!TRAINING) return;
    const snap = state.snap;
    const reviews = savedReviews(snap?.coachReviews, snap?.revision);
    $("#reviewCount").textContent = reviews.length;
    const content = $("#coachContent");
    if (!snap) {
      content.innerHTML = state.pendingPracticeSave != null ? "" : state.startupError
        ? `<p role="alert">${escapeHtml(state.startupError)}</p><button id="retryStart" class="coach-primary" ${state.starting ? "disabled" : ""}>Try again</button>`
        : `<p>Preparing your practice board…</p>`;
      if ($("#retryStart")) $("#retryStart").onclick = startMatch;
      return;
    }
    const last = reviews.at(-1);
    let html = last ? `<div class="coach-last"><span class="coach-badge ${last.matched ? "match" : "explore"}">${last.matched ? "✓" : ""}</span><span>${last.matched ? "Matched Clairo" : "Compare your last move"}<button id="seeDecision">Review</button></span></div>` : "";
    if (snap.turn.over) {
      html += `<div class="coach-empty"><b>Practice complete.</b><p>Review your decisions, save your journal, or deal a new board.</p><button id="finishReview" class="coach-primary">Review decisions</button></div>`;
    } else if (state.busy || state.starting) {
      html += `<div class="coach-empty"><b>Updating the game…</b></div>`;
    } else if (!snap.turn.humanTurn) {
      html += `<div class="coach-empty"><b>Clairo is playing…</b></div>`;
    } else if (!state.coach) {
      html += `<div class="coach-empty">
        <button id="hintBtn" class="coach-primary" ${state.coachLoading ? "disabled" : ""}>${state.coachLoading ? "Thinking…" : "Hint"}</button>
        ${state.coachError ? `<p role="alert">${escapeHtml(state.coachError)}</p>` : ""}</div>`;
    } else {
      html += `<div class="coach-ideas"><div class="coach-ideas-heading">${state.coach.forced ? "Only one legal action" : "Clairo's top ideas"}<span>Click to highlight</span></div>${state.coach.choices.slice(0, 3).map((a, i) => `
        <button class="coach-choice ${state.coachHighlight?.index === a.index ? "selected" : ""}" data-coach-choice="${i}">
          <span class="coach-rank">${i + 1}</span><span><b>${escapeHtml(reviewMoveLabel(a))}</b><small>Preference ${(a.preference * 100).toFixed(1)}%</small></span>
        </button>`).join("")}<details class="coach-details"><summary>Position details</summary><p class="coach-fact">${escapeHtml((state.coachHighlight || state.coach.choices[0]).fact)}</p></details></div>`;
    }
    content.innerHTML = html;
    if ($("#hintBtn")) $("#hintBtn").onclick = requestHint;
    for (const id of ["seeDecision", "finishReview"]) if ($("#" + id)) $("#" + id).onclick = openDecisionReview;
    for (const button of $$("[data-coach-choice]")) button.onclick = () => {
      if (state.busy || state.starting || !state.coach || state.coach.revision !== state.snap?.revision) return;
      state.coachHighlight = state.coach.choices[Number(button.dataset.coachChoice)];
      const modes = { BUILD_SETTLEMENT: "settlement", BUILD_CITY: "city", BUILD_ROAD: "road" };
      if (modes[state.coachHighlight.type]) state.mode = modes[state.coachHighlight.type];
      renderCoach(); renderBoard(); renderControls();
    };
  }

  function renderCoachHighlight(svg, geo) {
    const choice = state.coachHighlight;
    if (!TRAINING || !choice || state.coach?.revision !== state.snap.revision) return;
    let point;
    if (["BUILD_SETTLEMENT", "BUILD_CITY"].includes(choice.type)) point = geo.nodes.get(choice.value);
    if (choice.type === "BUILD_ROAD") {
      const edge = geo.edges.get(edgeKey(choice.value));
      if (edge) {
        point = { x: (edge.a.x + edge.b.x) / 2, y: (edge.a.y + edge.b.y) / 2 };
        svg.append(svgElement("line", { class: "coach-board-line", x1: edge.a.x, y1: edge.a.y, x2: edge.b.x, y2: edge.b.y }));
      }
    }
    if (choice.type === "MOVE_ROBBER") {
      const targetKey = coordKey(choice.value.coordinate);
      const tile = geo.tiles.find(entry => coordKey(entry.tile.coord) === targetKey);
      if (tile) {
        const corners = tile.corners.map(p => ({
          x: tile.center.x + (p.x - tile.center.x) * .88,
          y: tile.center.y + (p.y - tile.center.y) * .88,
        }));
        const outline = svgElement("g", {class: "coach-tile-highlight", "pointer-events": "none",
          "data-coach-coordinate": targetKey, "aria-label": choice.label});
        outline.append(svgElement("polygon", {class: "coach-target-outline", points: pointsAttr(corners)}));
        outline.append(svgElement("polygon", {class: "coach-target-line", points: pointsAttr(corners)}));
        svg.append(outline);
        // Keep the rank above and right of the number chit and robber target.
        point = {x: tile.center.x + .43, y: tile.center.y - .55};
      }
    }
    if (!point) return;
    const group = svgElement("g", { class: "coach-board-marker", "pointer-events": "none" });
    group.append(svgElement("rect", { x: point.x - .18, y: point.y - .18,
      width: .36, height: .36, rx: .04 }));
    const label = svgElement("text", { x: point.x, y: point.y + .07, "text-anchor": "middle" });
    label.textContent = choice.rank;
    group.append(label); svg.append(group);
  }

  // ---------------------------------------------------------------- hand

  const DEV_PLAY_ACTION = {
    KNIGHT: "PLAY_KNIGHT_CARD",
    YEAR_OF_PLENTY: "PLAY_YEAR_OF_PLENTY",
    MONOPOLY: "PLAY_MONOPOLY",
    ROAD_BUILDING: "PLAY_ROAD_BUILDING",
  };
  const DEV_SHORT = {
    KNIGHT: "Knight",
    YEAR_OF_PLENTY: "Plenty",
    MONOPOLY: "Monopoly",
    ROAD_BUILDING: "2 Roads",
    VICTORY_POINT: "+1 VP",
  };

  function playDevCard(actionType) {
    if (state.busy || state.starting || !state.snap || !state.snap.turn.humanTurn || state.snap.turn.over) return;
    if (actionType === "PLAY_YEAR_OF_PLENTY") return openYearOfPlenty();
    if (actionType === "PLAY_MONOPOLY") return openMonopoly();
    const action = actionOf(actionType);
    if (action) sendAction(action.index);
  }

  function renderHand() {
    const snap = state.snap;
    if (!snap) return;
    const human = snap.players.find((player) => !player.isBot);
    const resources = human.resources || [0, 0, 0, 0, 0];
    const tradableSet = new Set(
      (snap.turn.humanTurn && !state.busy && !state.starting && !snap.turn.over && !snap.turn.initial && !snap.turn.discarding && !snap.turn.movingRobber)
        ? (snap.trades || []).map((t) => t.give)
        : []
    );
    const cards = RESOURCES.map((resource, index) => {
      const palette = RES[resource];
      const count = resources[index] || 0;
      const tradable = tradableSet.has(resource);
      const tag = tradable ? "button" : "div";
      return `<${tag} class="resource-card ${count ? "" : "empty"}${tradable ? " tradable" : ""}"
        ${tradable ? `type="button" data-hand-trade="${resource}" aria-label="Trade ${palette.name}, ${count} available" aria-haspopup="dialog" aria-controls="tradeModal"` : ""}
        style="--card-hi:${palette.hi};--card-lo:${palette.lo}"
        title="${palette.name}: ${count}${tradable ? " — click to bank trade" : ""}">
        <span class="rc-count">${count}</span>
        <svg class="rc-icon"><use href="#${palette.icon}"/></svg>
        <span class="rc-name">${palette.name}</span>
      </${tag}>`;
    }).join("");
    const devs = [];
    (human.devCards || []).forEach((count, index) => {
      if (!count) return;
      const key = DEV_ORDER[index];
      const card = DEV[key];
      if (!card) return;
      const playType = DEV_PLAY_ACTION[key];
      const canPlay = Boolean(playType && snap.turn.humanTurn && !state.busy && !state.starting && !snap.turn.over && hasAction(playType));
      const isVp = key === "VICTORY_POINT";
      devs.push(`<button type="button" class="dev-mini-card${isVp ? " vp" : ""}${canPlay ? " playable" : ""}"
        ${canPlay ? `data-hand-dev="${playType}"` : "disabled"}
        title="${card.name}${canPlay ? " — click to play" : ""}">
        <span class="dev-mini-count">${count}</span>
        <svg><use href="#${card.icon}"/></svg>
        ${canPlay ? `<span class="dev-play-tag">Play</span>` : ""}
        <span class="dev-mini-name">${DEV_SHORT[key] || card.name}</span>
      </button>`);
    });
    $("#handPanel").innerHTML = `
      <div class="resource-cards">${cards}</div>
      <div class="hand-devs${devs.length ? " has-devs" : ""}">
        ${devs.length ? devs.join("") : `<div class="hand-devs-empty"><svg><use href="#i-card"/></svg><span>No Dev</span></div>`}
      </div>`;
    for (const btn of $$("[data-hand-dev]")) {
      btn.onclick = () => playDevCard(btn.dataset.handDev);
    }
    for (const card of $$("[data-hand-trade]")) {
      card.onclick = () => openTrade(card.dataset.handTrade);
    }
  }

  // ---------------------------------------------------------------- prompt / controls

  function renderPrompt() {
    const snap = state.snap;
    if (!snap) return;
    const turn = snap.turn;
    const match = snap.match || {};
    const human = snap.players.find((player) => !player.isBot);
    const vp = human ? human.vp : 0;
    const filled = Math.max(0, Math.min(15, vp));
    const meter = Array.from({ length: 15 }, (_, index) =>
      `<i class="${index < filled ? "on" : ""}"></i>`).join("");
    const legPrefix = match.paired ? `Game ${match.leg} of 2 · ` : "";
    const kicker = turn.over
      ? `${legPrefix}Final score`
      : `${legPrefix}${turn.humanTurn ? "Your turn" : "Clairo's turn"}`;
    const sub = turn.over
      ? `${vp} / 15 VP`
      : `Turn ${turn.number} · ${human.color === "red" ? "Red (1st)" : "Blue (2nd)"}`;
    $("#promptPanel").innerHTML = `
      <div class="prompt-top">
        <span class="prompt-kicker">${escapeHtml(kicker)}</span>
        <span class="prompt-sub">${escapeHtml(sub)}</span>
      </div>
      <div class="prompt-title">${escapeHtml(turn.text)}</div>
      <div class="turn-meter">${meter}</div>`;
  }

  function formatClock(seconds, kind) {
    const secs = Math.max(0, Math.ceil(seconds));
    if (kind === "roll") return `${secs}s`;
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function renderTimer() {
    const snap = state.snap;
    const bar = $("#clockBar");
    if (!snap || snap.turn.over) {
      if (bar) bar.classList.add("hidden");
      return;
    }
    if (!snap.turn.humanTurn) {
      const prog = snap.bot && snap.bot.thinking && snap.bot.progress != null ? Number(snap.bot.progress) : null;
      if (bar && prog != null) {
        const pct = Math.max(0, Math.min(100, Math.round(prog * 100)));
        bar.classList.remove("hidden", "roll", "warn", "urgent");
        bar.classList.add("thinking");
        $("#clockLabel").textContent = "Clairo";
        $("#clockText").textContent = `${pct}%`;
        $("#clockFill").style.width = `${pct}%`;
      } else if (bar) {
        bar.classList.add("hidden");
      }
      const waitPct = $("#waitPct");
      if (waitPct && prog != null) {
        waitPct.textContent = ` ${Math.round(prog * 100)}%`;
      }
      return;
    }
    if (!state.timerKind) {
      if (bar) bar.classList.add("hidden");
      return;
    }
    const rem = Math.max(0, (state.timerEndsAt - performance.now()) / 1000);
    const total = state.timerTotal || (state.timerKind === "roll" ? 20 : 60);
    const pct = Math.max(0, Math.min(100, (rem / total) * 100));
    const formatted = formatClock(rem, state.timerKind);

    if (bar) {
      bar.classList.remove("hidden", "roll", "warn", "urgent", "thinking");
      if (state.timerKind === "roll") {
        bar.classList.add("roll");
      } else if (rem <= 10) {
        bar.classList.add("urgent");
      } else if (rem <= 20) {
        bar.classList.add("warn");
      }
      $("#clockLabel").textContent = state.timerKind === "roll" ? "Auto-roll" : "Time left";
      $("#clockText").textContent = formatted;
      $("#clockFill").style.width = `${pct.toFixed(1)}%`;
    }

    const pillText = $("#turnPillText");
    if (pillText && !state.busy) {
      const modeLabel = state.mode === "road" ? "Place road (Esc)"
        : state.mode === "settlement" ? "Place settlement (Esc)"
        : state.mode === "city" ? "Upgrade to city (Esc)" : null;
      pillText.textContent = modeLabel || snap.turn.text || (state.timerKind === "roll" ? "Roll the dice" : "Your turn");
    }

    const rollLabel = $("#rollBtnLabel");
    if (rollLabel && state.timerKind === "roll") {
      rollLabel.textContent = `Roll dice (${formatted})`;
    }

    if (rem <= 0.02) {
      const now = performance.now();
      if (!state.lastExpirePoll || now - state.lastExpirePoll > 260) {
        state.lastExpirePoll = now;
        setTimeout(poll, 50);
      }
    }
  }

  function hasAction(type) {
    return state.snap && state.snap.actions.some((action) => action.type === type);
  }

  function actionOf(type) {
    return state.snap && state.snap.actions.find((action) => action.type === type);
  }

  function targetCount(type) {
    const targets = state.snap.targets;
    if (type === "BUILD_SETTLEMENT") return targets.settlements.length;
    if (type === "BUILD_CITY") return targets.cities.length;
    if (type === "BUILD_ROAD") return targets.roads.length;
    return 0;
  }

  function costIcons(resources) {
    return resources.map((resource) =>
      `<span class="cost-dot" style="background:${RES[resource].hi}" title="${RES[resource].name}"></span>`).join("");
  }

  function buildButton(kind, title, cls, remaining) {
    const type = kind === "road" ? "BUILD_ROAD" : kind === "settlement" ? "BUILD_SETTLEMENT" : "BUILD_CITY";
    const disabled = state.busy || state.starting || !hasAction(type) || !targetCount(type);
    const icon = kind === "road" ? "i-road" : kind === "settlement" ? "i-house" : "i-city";
    return `<button class="col-btn ${cls} ${state.mode === kind ? "active" : ""}" data-build="${kind}" ${disabled ? "disabled" : ""}
      title="Build ${title} (${remaining} left)">
      <span class="cb-left">${remaining}</span>
      <svg><use href="#${icon}"/></svg>
      <span class="cb-lbl">${title}</span>
      <span class="cb-cost">${costIcons(COSTS[kind])}</span>
    </button>`;
  }

  function syncSidebarResign() {
    const btn = $("#sidebarResignBtn");
    if (!btn) return;
    const show = Boolean(state.snap && !state.snap.turn.over);
    btn.classList.toggle("hidden", !show);
  }

  function renderControls() {
    const snap = state.snap;
    if (!snap) return;
    if (state.boardFocusPending) queueMicrotask(restoreBoardControlFocus);
    syncSidebarResign();
    renderTurnPill();
    const turn = snap.turn;
    const panel = $("#controlsPanel");
    if (state.busy) {
      panel.innerHTML = `<div class="dock-note" role="status">Updating move…</div>`;
      return;
    }
    if (turn.over) {
      if (snap.match && snap.match.canNextLeg) {
        panel.innerHTML = `<button class="col-cta" id="panelNextLegBtn">Play Game 2 (Flipped)</button>`;
        $("#panelNextLegBtn").onclick = () => playNextLeg({ game: snap.id });
      } else {
        panel.innerHTML = `<button class="col-cta" id="panelNewMatchBtn">${TRAINING ? "Play again" : "New game"}</button>`;
        $("#panelNewMatchBtn").onclick = TRAINING ? requestNewMatch : startMatch;
      }
      return;
    }
    if (!turn.humanTurn) {
      const pct = snap.bot.thinking && snap.bot.progress != null ? ` ${Math.round(snap.bot.progress * 100)}%` : "";
      panel.innerHTML = `<div class="dock-note">${snap.bot.thinking
        ? `<span class="spin"></span> ${escapeHtml(turn.text)}…<b id="waitPct">${pct}</b>`
        : escapeHtml(turn.text)}</div>`;
      return;
    }
    if (turn.discarding) {
      panel.innerHTML = `<button class="col-cta" id="openDiscard">Discard ${turn.remainingDiscards} card${turn.remainingDiscards === 1 ? "" : "s"}</button>`;
      $("#openDiscard").onclick = () => openDiscard();
      return;
    }
    if (turn.movingRobber) {
      panel.innerHTML = `<div class="dock-note">Move robber · choose a hex</div>`;
      return;
    }
    if (turn.phase === "DECIDE_TRADE") {
      const response = snap.actions.find((action) => action.type === "ACCEPT_TRADE") ||
                       snap.actions.find((action) => action.type === "REJECT_TRADE");
      const counts = response && Array.isArray(response.value) ? response.value : null;
      const offers = counts ? counts.slice(0, 5) : [];
      const asks = counts ? counts.slice(5, 10) : [];
      const side = (list, fallback) => {
        const parts = list.map((count, index) => count ? `${count} ${RESOURCES[index]}` : null).filter(Boolean);
        return parts.length ? parts.join(", ") : fallback;
      };
      panel.innerHTML = `
        <div class="dock-note">Clairo: <b>${side(offers, "nothing")}</b> → <b>${side(asks, "nothing")}</b></div>
        <button class="col-cta green" data-trade-reply="ACCEPT_TRADE">Accept</button>
        <button class="col-cta neutral" data-trade-reply="REJECT_TRADE">Decline</button>`;
      for (const button of $$("[data-trade-reply]")) {
        button.onclick = () => {
          const action = actionOf(button.dataset.tradeReply);
          if (action) sendAction(action.index);
        };
      }
      return;
    }
    if (turn.initial) {
      const step = turn.phase === "BUILD_INITIAL_SETTLEMENT" ? "settlement" : "road";
      panel.innerHTML = `<div class="dock-note">${step === "settlement"
        ? "Click a glowing dot to place your settlement"
        : "Click a glowing edge to place your road"}</div>`;
      return;
    }

    const roll = actionOf("ROLL");
    if (roll) {
      const knight = actionOf("PLAY_KNIGHT_CARD");
      panel.innerHTML = `
        ${knight ? `<button class="col-cta dark" id="preRollKnight" ${state.busy ? "disabled" : ""}><svg><use href="#i-knight"/></svg> Knight</button>` : ""}
        <button class="col-cta" id="rollBtn" ${state.busy ? "disabled" : ""}><svg><use href="#i-dice"/></svg> <span id="rollBtnLabel">Roll dice</span></button>`;
      $("#rollBtn").onclick = () => sendAction(roll.index, true, "ROLL");
      if (knight) $("#preRollKnight").onclick = () => sendAction(knight.index, true, "PLAY_KNIGHT_CARD");
      return;
    }

    const human = snap.players.find((p) => !p.isBot) || { roads: 0, settlements: 0, cities: 0 };
    const end = actionOf("END_TURN");
    const parts = [];
    if (turn.roadBuilding) {
      parts.push(`<span class="dock-free-tag">${turn.freeRoads} free road${turn.freeRoads === 1 ? "" : "s"}</span>`);
    }
    parts.push(`
      <button class="col-btn trade-btn" id="tradeBtn" ${snap.trades.length ? "" : "disabled"} title="Bank / port trade">
        <svg><use href="#i-trade"/></svg>
        <span class="cb-lbl">Trade</span>
      </button>
      <button class="col-btn dev-btn" id="buyDev" ${hasAction("BUY_DEVELOPMENT_CARD") ? "" : "disabled"} title="Buy development card">
        <svg><use href="#i-card"/></svg>
        <span class="cb-lbl">Dev</span>
        <span class="cb-cost">${costIcons(COSTS.dev)}</span>
      </button>
      ${buildButton("road", "Road", "road-btn", human.roads)}
      ${buildButton("settlement", "Settle", "sett-btn", human.settlements)}
      ${buildButton("city", "City", "city-btn", human.cities)}
      <button class="col-btn end-btn" id="endTurn" ${end ? "" : "disabled"} title="End turn">
        <svg><use href="#i-check"/></svg>
        <span class="cb-lbl">End</span>
      </button>`);
    panel.innerHTML = parts.join("");

    for (const button of $$("[data-build]")) {
      button.onclick = () => {
        if (state.busy || state.starting) return;
        const mode = button.dataset.build;
        state.mode = state.mode === mode ? null : mode;
        renderBoard();
        renderControls();
      };
    }
    $("#buyDev").onclick = () => {
      const action = actionOf("BUY_DEVELOPMENT_CARD");
      if (action) sendAction(action.index);
    };
    $("#tradeBtn").onclick = () => openTrade();
    if ($("#endTurn")) $("#endTurn").onclick = () => { if (end) sendAction(end.index); };
  }

  function renderEvaluation() {
    const snap = state.snap;
    const estimate = snap?.evaluation;
    const valid = TRAINING && estimate && typeof estimate.human === "number"
      && Number.isFinite(estimate.human) && estimate.revision === snap.revision;
    document.body.classList.toggle("has-evaluation", Boolean(valid));
    if (!valid) return;
    const panel = $("#evaluationPanel");
    const human = snap.players.find(player => !player.isBot);
    const color = human?.color === "blue" ? "blue" : "red";
    const probability = Math.max(0, Math.min(1, estimate.human));
    const percent = Math.round(probability * 100);
    const display = !snap.turn.over && percent === 0 ? "<1%"
      : !snap.turn.over && percent === 100 ? ">99%" : `${percent}%`;
    const botDisplay = !snap.turn.over && percent === 0 ? ">99%"
      : !snap.turn.over && percent === 100 ? "<1%" : `${100 - percent}%`;
    panel.style.setProperty("--human-color", PLAYER[color].hi);
    panel.style.setProperty("--bot-color", PLAYER[color === "red" ? "blue" : "red"].hi);
    panel.style.setProperty("--human-share", `${probability * 100}%`);
    panel.setAttribute("aria-busy", String(state.busy || state.starting));
    panel.classList.toggle("updating", state.busy || state.starting);
    panel.title = `You: ${display} · Clairo: ${botDisplay}. Clairo's estimate uses both players' resource hands. Dice and hidden cards can change the outcome.`;
    $("#evaluationValue").textContent = display;
    $("#evaluationTrack").setAttribute("aria-valuenow", String(percent));
    $("#evaluationTrack").setAttribute("aria-valuetext", `${display} estimated chance for you`);
  }

  function humanTurnInstruction() {
    const turn = state.snap.turn;
    if (turn.discarding) return "Choose cards to discard";
    if (turn.movingRobber) return "Move the robber";
    if (turn.phase === "BUILD_INITIAL_SETTLEMENT" || state.mode === "settlement") return "Place your settlement";
    if (turn.phase === "BUILD_INITIAL_ROAD" || turn.roadBuilding || state.mode === "road") return "Place your road";
    if (state.mode === "city") return "Choose a settlement to upgrade";
    if (turn.phase === "DECIDE_TRADE") return "Respond to the trade";
    if (hasAction("ROLL")) return "Roll the dice";
    return "Your turn";
  }

  function renderTurnPill() {
    syncResetControls();
    renderEvaluation();
    const snap = state.snap;
    if (!snap) return;
    const pill = $("#turnPill");
    const text = $("#turnPillText");
    const ready = snap.turn.humanTurn && !snap.turn.over && !state.busy;
    pill.classList.toggle("human", ready);
    document.body.classList.toggle("your-turn", ready);
    pill.classList.toggle("bot", !snap.turn.over && (state.busy || !snap.turn.humanTurn));
    pill.classList.toggle("over", snap.turn.over);
    const pct = !snap.turn.humanTurn && !snap.turn.over && snap.bot.thinking && snap.bot.progress != null
      ? ` · ${Math.round(snap.bot.progress * 100)}%` : "";
    text.textContent = snap.turn.over
      ? (snap.turn.humanWon ? "You win" : "Clairo wins")
      : state.busy ? "Updating move…"
      : snap.turn.humanTurn ? humanTurnInstruction() : snap.bot.thinking ? `Clairo is thinking${pct}` : "Clairo's turn";
  }

  function renderMatchPill() {
    const snap = state.snap;
    const pill = $("#matchPill");
    if (!snap) {
      pill.classList.add("hidden");
      return;
    }
    const human = snap.players.find((p) => !p.isBot);
    const color = human ? human.color : "red";
    const order = human ? human.seatOrder : "1st";
    const match = snap.match || {};
    const label = match.paired
      ? `Game ${match.leg} of 2 · ${PLAYER[color].name} (${order})`
      : `${PLAYER[color].name} (${order})`;
    pill.classList.remove("hidden");
    pill.innerHTML = `<span class="seat-dot ${color}"></span><span>${escapeHtml(label)}</span>`;
  }

  // ---------------------------------------------------------------- interaction

  function boardTargetKey(target) {
    if (!target) return "";
    return `${target.dataset.kind}:${target.dataset.node ?? target.dataset.edge ?? target.dataset.key}`;
  }

  function focusBoardTarget(target, targets) {
    for (const item of targets) item.setAttribute("tabindex", item === target ? "0" : "-1");
    target?.focus({ preventScroll: true });
  }

  function syncBoardTargetFocus(svg, key, restoreFocus) {
    const targets = [...svg.querySelectorAll("[data-kind]")];
    const selected = targets.find(target => boardTargetKey(target) === key) || targets[0];
    for (const target of targets) target.setAttribute("tabindex", target === selected ? "0" : "-1");
    if (restoreFocus && selected) {
      state.boardFocusPending = false;
      selected.focus({ preventScroll: true });
    } else if (restoreFocus) {
      state.boardFocusPending = true;
    }
  }

  function restoreBoardControlFocus() {
    if (!state.boardFocusPending || state.busy || state.starting || $("#resetPane").open || $("#reviewPane").open) return;
    const active = document.activeElement;
    if (active && active !== document.body && !$("#board").contains(active)) {
      state.boardFocusPending = false;
      return;
    }
    const control = $("#controlsPanel").querySelector("button:not([disabled])");
    if (control) {
      state.boardFocusPending = false;
      control.focus({ preventScroll: true });
    }
  }

  function onBoardKeydown(event) {
    const target = event.target.closest("[data-kind]");
    if (!target || event.altKey || event.ctrlKey || event.metaKey) return;
    const activate = event.key === "Enter" || event.key === " ";
    const navigate = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key);
    if (!activate && !navigate) return;
    event.preventDefault();
    event.stopPropagation();
    if (state.busy || state.starting || !state.snap?.turn.humanTurn || state.snap.turn.over) return;
    if (activate) {
      if (!event.repeat) onBoardClick(event);
      return;
    }
    const targets = [...$("#board").querySelectorAll("[data-kind]")];
    let next = target;
    if (event.key === "Home") next = targets[0];
    else if (event.key === "End") next = targets.at(-1);
    else {
      const current = target.getBoundingClientRect();
      const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
      const direction = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
      let best = Infinity;
      for (const candidate of targets) {
        const rect = candidate.getBoundingClientRect();
        const dx = rect.x + rect.width / 2 - current.x - current.width / 2;
        const dy = rect.y + rect.height / 2 - current.y - current.height / 2;
        const along = horizontal ? dx : dy, across = horizontal ? dy : dx;
        if (along * direction < 1) continue;
        const score = Math.hypot(dx, dy) + Math.abs(across) * 2;
        if (score < best) { best = score; next = candidate; }
      }
    }
    focusBoardTarget(next, targets);
  }

  function touchPlacementEvent(event) {
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY) || event.pointerType === "mouse") return false;
    if (event.detail === 0 && !["touch", "pen"].includes(event.pointerType)) return false;
    return ["touch", "pen"].includes(event.pointerType) || event.sourceCapabilities?.firesTouchEvents === true
      || window.matchMedia?.("(pointer: coarse)").matches === true;
  }

  function screenTargetPoint(target, xAttribute, yAttribute) {
    const xValue = target.getAttribute(xAttribute), yValue = target.getAttribute(yAttribute);
    const matrix = target.getScreenCTM?.();
    if (xValue == null || yValue == null || String(xValue).trim() === "" || String(yValue).trim() === "" || !matrix) return null;
    if (![matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].every(Number.isFinite)
      || matrix.a * matrix.d - matrix.b * matrix.c === 0) return null;
    const x = Number(xValue), y = Number(yValue);
    const point = {x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f};
    return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
  }

  function nearbyPlacementTarget(event) {
    const turn = state.snap?.turn;
    if (!turn?.humanTurn || turn.over || turn.movingRobber) return null;
    const candidates = [];
    for (const target of $("#board").querySelectorAll("[data-kind]")) {
      const kind = target.dataset.kind;
      let distance;
      if (kind === "node") {
        const type = state.mode === "city" && !turn.initial ? "BUILD_CITY" : "BUILD_SETTLEMENT";
        if (!state.snap.actions.some(action => action.type === type && action.value === Number(target.dataset.node))) continue;
        const point = screenTargetPoint(target, "cx", "cy");
        if (!point) continue;
        distance = Math.hypot(event.clientX - point.x, event.clientY - point.y);
      } else if (kind === "edge") {
        const edge = target.dataset.edge.split("-").map(Number);
        if (!state.snap.actions.some(action => action.type === "BUILD_ROAD" && action.value[0] === edge[0] && action.value[1] === edge[1])) continue;
        const a = screenTargetPoint(target, "x1", "y1"), b = screenTargetPoint(target, "x2", "y2");
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y, lengthSquared = dx * dx + dy * dy;
        const along = lengthSquared ? Math.max(0, Math.min(1, ((event.clientX - a.x) * dx + (event.clientY - a.y) * dy) / lengthSquared)) : 0;
        distance = Math.hypot(event.clientX - a.x - along * dx, event.clientY - a.y - along * dy);
      } else continue;
      if (distance <= 22) candidates.push({target, distance});
    }
    candidates.sort((a, b) => a.distance - b.distance);
    // Shared endpoints and equally close sites need a clearer tap.
    if (candidates.length > 1 && candidates[1].distance - candidates[0].distance <= 2) return null;
    return candidates[0]?.target || null;
  }

  function onBoardClick(event) {
    if (state.busy || state.starting || $("#resetPane").open || $("#reviewPane").open) return;
    let hit = event.target.closest("[data-kind]");
    const touchPlacement = touchPlacementEvent(event) && !state.snap?.turn.movingRobber && hit?.dataset.kind !== "hex";
    if (touchPlacement && hit?.dataset.kind !== "node") hit = nearbyPlacementTarget(event);
    if (!hit) {
      if (state.mode && !touchPlacement) {
        state.mode = null;
        renderBoard();
        renderControls();
        renderTimer();
      }
      return;
    }
    if (!state.snap || state.busy) return;
    const kind = hit.dataset.kind;
    if (kind === "node") {
      const node = Number(hit.dataset.node);
      const turn = state.snap.turn;
      const type = turn.initial ? "BUILD_SETTLEMENT" : state.mode === "city" ? "BUILD_CITY" : "BUILD_SETTLEMENT";
      const action = state.snap.actions.find((item) => item.type === type && item.value === node);
      if (action) sendAction(action.index);
    } else if (kind === "edge") {
      const edge = hit.dataset.edge.split("-").map(Number);
      const action = state.snap.actions.find((item) => item.type === "BUILD_ROAD" &&
        item.value[0] === edge[0] && item.value[1] === edge[1]);
      if (action) sendAction(action.index);
    } else if (kind === "hex") {
      if (performance.now() < state.robberReadyAt) return;
      const index = Number(hit.dataset.index);
      if (Number.isFinite(index)) sendAction(index, true, "MOVE_ROBBER");
    }
  }

  // ---------------------------------------------------------------- discard

  function openDiscard() {
    if (state.busy || state.starting || !state.snap || !state.snap.turn.discarding) return;
    renderDiscard(true);
    openLegacyModal("discardModal");
  }

  function canDiscardCard(card) {
    return !state.busy && !state.starting && !card.disabled && card.getAttribute("aria-disabled") !== "true";
  }

  function renderDiscard(force = false) {
    const snap = state.snap;
    if (!snap) return;
    const turn = snap.turn;
    const modal = $("#discardModal");
    if (!turn.humanTurn || !turn.discarding || turn.remainingDiscards <= 0) {
      closeLegacyModal(modal);
      state.discardNeed = -1;
      return;
    }
    const shouldOpen = !force && !modal.classList.contains("open");
    const cardFocus = capturePickerFocus($("#discardCards"));
    if (state.discardNeed !== turn.remainingDiscards) {
      state.discardNeed = turn.remainingDiscards;
      state.discardSelected = {};
    }
    const human = snap.players.find((player) => !player.isBot);
    const resources = human.resources || [0, 0, 0, 0, 0];
    const selectedTotal = Object.values(state.discardSelected).reduce((a, b) => a + b, 0);
    $("#discardHint").textContent = `A seven was rolled. Click cards below to discard ${turn.remainingDiscards} card${turn.remainingDiscards === 1 ? "" : "s"}.`;
    $("#discardCards").innerHTML = RESOURCES.map((resource, index) => {
      const palette = RES[resource];
      const have = resources[index] || 0;
      const picked = state.discardSelected[resource] || 0;
      const canAdd = !state.busy && have > picked && selectedTotal < turn.remainingDiscards;
      return `<div class="pick-card ${picked ? "selected" : ""} ${have ? "" : "disabled"}"
        style="--card-hi:${palette.hi};--card-lo:${palette.lo}"
        title="${canAdd ? `Click to discard 1 ${palette.name}` : palette.name}">
        ${picked ? `<button type="button" class="minus" data-minus="${resource}" ${state.busy ? "disabled" : ""} aria-label="Remove ${palette.name}">−</button>` : ""}
        <button type="button" class="discard-card-add" data-discard-card="${resource}" ${canAdd ? "" : "disabled"}
          aria-label="Discard ${palette.name}, ${picked} selected of ${have}">
          <svg class="rc-icon"><use href="#${palette.icon}"/></svg>
          <span class="pick-name">${palette.name}</span>
          <span class="pick-count">${picked} / ${have}</span>
        </button>
      </div>`;
    }).join("");
    for (const card of $$("[data-discard-card]")) {
      card.onclick = (e) => {
        if (!canDiscardCard(card) || e.target.closest("[data-minus]")) return;
        const resource = card.dataset.discardCard;
        const selected = Object.values(state.discardSelected).reduce((a, b) => a + b, 0);
        if (selected < turn.remainingDiscards) {
          state.discardSelected[resource] = (state.discardSelected[resource] || 0) + 1;
          renderDiscard();
        }
      };
      card.onkeydown = (event) => {
        if (event.repeat && ["Enter", " "].includes(event.key)) event.preventDefault();
      };
    }
    for (const button of $$("[data-minus]")) {
      button.onclick = (e) => {
        e.stopPropagation();
        if (state.busy || state.starting) return;
        const resource = button.dataset.minus;
        state.discardSelected[resource] = Math.max(0, (state.discardSelected[resource] || 0) - 1);
        renderDiscard();
      };
    }
    $("#discardCount").textContent = `${selectedTotal} / ${turn.remainingDiscards} selected`;
    $("#discardBtn").disabled = state.busy || selectedTotal !== turn.remainingDiscards;
    if (cardFocus?.startsWith("[data-discard-card=") && !$("#discardBtn").disabled) $("#discardBtn").focus();
    else restorePickerFocus($("#discardCards"), cardFocus);
    if (shouldOpen) openLegacyModal("discardModal");
    $("#discardBtn").onclick = async () => {
      if (state.busy || state.starting || selectedTotal !== turn.remainingDiscards) return;
      const resources = [];
      for (const resource of RESOURCES) {
        for (let i = 0; i < (state.discardSelected[resource] || 0); i += 1) resources.push(resource);
      }
      state.busy = true;
      renderTurnPill();
      renderControls();
      renderHand();
      renderCoach();
      renderDiscard();
      try {
        const snap = await api("/api/discard", { game: gameId(), resources, revision: state.snap.revision });
        state.discardNeed = -1;
        state.discardSelected = {};
        closeLegacyModal(modal);
        applySnapshot(snap);
      } catch (error) {
        toast(error.message, true);
      } finally {
        state.busy = false;
        refreshInteractivePanels();
        renderDiscard();
      }
    };
  }

  // ---------------------------------------------------------------- pickers

  function openYearOfPlenty() {
    const actions = state.snap.actions.filter((action) => action.type === "PLAY_YEAR_OF_PLENTY");
    if (!actions.length) return;
    const seen = new Map();
    let targetCount = 2;
    for (const action of actions) {
      const vals = Array.isArray(action.value) ? action.value : [action.value];
      targetCount = Math.max(targetCount, vals.length);
      const key = [...vals].sort().join("+");
      if (!seen.has(key)) seen.set(key, action);
    }
    // If bank only had 1 card total, targetCount matches available actions
    const maxActionLen = Math.max(...actions.map((a) => (Array.isArray(a.value) ? a.value.length : 1)));
    targetCount = maxActionLen;

    state.picker = { kind: "yop", picked: [], seen, targetCount };
    $("#pickerTitle").textContent = "Year of Plenty";
    $("#pickerHint").textContent = `Click ${targetCount === 1 ? "a card" : "two cards"} below to add to your pile (click a chosen card to remove it).`;
    $("#pickerChoices").classList.add("cards-layout");
    renderYearOfPlenty();
    openLegacyModal("pickerModal");
  }

  function renderYearOfPlenty() {
    const p = state.picker;
    if (!p || p.kind !== "yop") return;
    const pickerFocus = capturePickerFocus($("#pickerChoices"));
    const { picked, seen, targetCount } = p;
    const canAdd = (res) => {
      if (picked.length >= targetCount) return false;
      const next = [...picked, res];
      if (next.length === targetCount) {
        return seen.has([...next].sort().join("+"));
      }
      // Still room for more picks: check if any legal action contains all items in `next`
      const need = {};
      for (const r of next) need[r] = (need[r] || 0) + 1;
      for (const key of seen.keys()) {
        const have = {};
        for (const r of key.split("+")) have[r] = (have[r] || 0) + 1;
        if (Object.entries(need).every(([r, c]) => (have[r] || 0) >= c)) return true;
      }
      return false;
    };

    const slotsHtml = Array.from({ length: targetCount }, (_, i) => {
      const res = picked[i];
      if (!res) {
        return `<div class="yop-slot"><span>Card ${i + 1}</span></div>`;
      }
      const pal = RES[res];
      return `<button type="button" class="yop-slot filled" data-yop-remove="${i}"
        style="--card-hi:${pal.hi};--card-lo:${pal.lo}" title="Click to remove ${pal.name}">
        <span class="slot-remove">×</span>
        <svg><use href="#${pal.icon}"/></svg>
        <span class="slot-name">${pal.name}</span>
      </button>`;
    }).join(`<span class="yop-plus">+</span>`);

    const countOf = (res) => picked.filter((r) => r === res).length;
    const cardsHtml = RESOURCES.map((res) => {
      const pal = RES[res];
      const cnt = countOf(res);
      const ok = canAdd(res);
      return `<button type="button" class="picker-card-btn${cnt ? " selected" : ""}" data-yop-add="${res}"
        style="--card-hi:${pal.hi};--card-lo:${pal.lo}" ${ok ? "" : "disabled"}
        title="Add ${pal.name}">
        ${cnt ? `<span class="pc-badge">+${cnt}</span>` : ""}
        <svg><use href="#${pal.icon}"/></svg>
        <span class="pc-name">${pal.name}</span>
      </button>`;
    }).join("");

    const matched = picked.length === targetCount ? seen.get([...picked].sort().join("+")) : null;
    $("#pickerChoices").innerHTML = `
      <div class="yop-tray">${slotsHtml}</div>
      <div class="card-picker-5">${cardsHtml}</div>
      <div class="yop-footer">
        <button type="button" class="ghost small-dark" id="yopClearBtn" ${picked.length ? "" : "disabled"}>Clear</button>
        <button type="button" class="yop-confirm" id="yopConfirmBtn" ${matched ? "" : "disabled"}>
          Take ${targetCount === 1 ? "card" : "2 cards"}
        </button>
      </div>`;

    for (const btn of $$("[data-yop-add]")) {
      btn.onclick = () => {
        p.picked.push(btn.dataset.yopAdd);
        renderYearOfPlenty();
      };
    }
    for (const btn of $$("[data-yop-remove]")) {
      btn.onclick = () => {
        p.picked.splice(Number(btn.dataset.yopRemove), 1);
        renderYearOfPlenty();
      };
    }
    $("#yopClearBtn").onclick = () => {
      p.picked = [];
      renderYearOfPlenty();
    };
    restorePickerFocus($("#pickerChoices"), pickerFocus, matched ? "#yopConfirmBtn" : "[data-yop-add]:not(:disabled)");
    $("#yopConfirmBtn").onclick = () => {
      if (!matched || state.busy || state.starting || !state.snap?.turn.humanTurn || state.snap.turn.over) return;
      const choice = [...picked].sort().join("+");
      const action = state.snap.actions.find(item => item.type === "PLAY_YEAR_OF_PLENTY"
        && [...(Array.isArray(item.value) ? item.value : [item.value])].sort().join("+") === choice);
      if (!action) {
        if (hasAction("PLAY_YEAR_OF_PLENTY")) openYearOfPlenty();
        else closeLegacyModal($("#pickerModal"));
        toast("That choice is no longer available. Choose again.", true);
        return;
      }
      closeLegacyModal($("#pickerModal"));
      sendAction(action.index, true, "PLAY_YEAR_OF_PLENTY");
    };
  }

  function openMonopoly() {
    const pickerFocus = capturePickerFocus($("#pickerChoices"));
    const actions = state.snap.actions.filter((action) => action.type === "PLAY_MONOPOLY");
    const seen = new Map();
    for (const action of actions) if (!seen.has(action.value)) seen.set(action.value, action);
    state.picker = { kind: "monopoly" };
    $("#pickerTitle").textContent = "Monopoly";
    $("#pickerHint").textContent = "Pick a resource to take all of Clairo's cards of that type.";
    $("#pickerChoices").classList.add("cards-layout");
    $("#pickerChoices").innerHTML = `<div class="card-picker-5">${RESOURCES.map((resource) => {
      const action = seen.get(resource);
      const pal = RES[resource];
      return `<button type="button" class="picker-card-btn" ${action ? `data-monopoly-resource="${resource}"` : "disabled"}
        style="--card-hi:${pal.hi};--card-lo:${pal.lo}" title="Monopoly on ${pal.name}">
        <svg><use href="#${pal.icon}"/></svg>
        <span class="pc-name">${pal.name}</span>
      </button>`;
    }).join("")}</div>`;
    bindPicker();
    restorePickerFocus($("#pickerChoices"), pickerFocus);
    openLegacyModal("pickerModal");
  }

  function bindPicker() {
    for (const button of $$("#pickerChoices [data-monopoly-resource]")) {
      button.onclick = () => {
        if (state.busy || state.starting || !state.snap?.turn.humanTurn || state.snap.turn.over) return;
        const action = state.snap.actions.find(item => item.type === "PLAY_MONOPOLY" && item.value === button.dataset.monopolyResource);
        if (!action) {
          if (hasAction("PLAY_MONOPOLY")) openMonopoly();
          else closeLegacyModal($("#pickerModal"));
          toast("That choice is no longer available. Choose again.", true);
          return;
        }
        closeLegacyModal($("#pickerModal"));
        sendAction(action.index, true, "PLAY_MONOPOLY");
      };
    }
  }

  // ---------------------------------------------------------------- trade

  function matchTradePairs(gives, gets, tradeMap) {
    if (gives.length !== gets.length) return null;
    const used = new Array(gets.length).fill(false);
    const pairs = [];
    function dfs(i) {
      if (i === gives.length) return true;
      const g = gives[i];
      const row = tradeMap.get(g);
      if (!row) return false;
      const allowed = new Set(row.get.map((x) => x.resource));
      for (let j = 0; j < gets.length; j += 1) {
        if (used[j]) continue;
        const t = gets[j];
        if (t === g || !allowed.has(t)) continue;
        used[j] = true;
        pairs.push([g, t]);
        if (dfs(i + 1)) return true;
        pairs.pop();
        used[j] = false;
      }
      return false;
    }
    return dfs(0) ? pairs : null;
  }

  function canCompleteTrade(gives, gets, tradeMap) {
    if (gets.length > gives.length) return false;
    // Check that current `gets` can be matched to distinct entries of `gives`
    const usedG = new Array(gives.length).fill(false);
    function dfs(j) {
      if (j === gets.length) return true;
      const t = gets[j];
      for (let i = 0; i < gives.length; i += 1) {
        if (usedG[i]) continue;
        const g = gives[i];
        const row = tradeMap.get(g);
        if (!row || g === t) continue;
        if (!row.get.some((x) => x.resource === t)) continue;
        usedG[i] = true;
        if (dfs(j + 1)) return true;
        usedG[i] = false;
      }
      return false;
    }
    return dfs(0);
  }

  function playerPortRates(snap) {
    const rates = { wood: 4, brick: 4, sheep: 4, wheat: 4, ore: 4 };
    const human = snap && snap.players && snap.players.find((p) => !p.isBot);
    if (!human || !snap.board) return rates;
    const bld = snap.board.buildings || {};
    for (const port of (snap.board.ports || [])) {
      const owns = (port.edge || []).some((node) => {
        const b = bld[String(node)];
        return b && b.color === human.color;
      });
      if (!owns) continue;
      if (port.resource && rates[port.resource] != null) {
        rates[port.resource] = Math.min(rates[port.resource], port.rate || 2);
      } else {
        for (const r of RESOURCES) rates[r] = Math.min(rates[r], port.rate || 3);
      }
    }
    return rates;
  }

  function openTrade(preselectGive = null) {
    if (state.busy || state.starting || !state.snap || !state.snap.turn.humanTurn || state.snap.turn.over) return;
    const rows = state.snap.trades || [];
    const tradeMap = new Map(rows.map((r) => [r.give, r]));
    state.trade = { gives: [], gets: [], tradeMap };
    if (preselectGive && tradeMap.has(preselectGive)) {
      state.trade.gives.push(preselectGive);
    } else if (rows.length === 1) {
      state.trade.gives.push(rows[0].give);
    }
    renderTrade();
    openLegacyModal("tradeModal");
  }

  function renderTrade() {
    const body = $("#tradeBody");
    const pickerFocus = capturePickerFocus(body);
    const snap = state.snap;
    const t = state.trade;
    if (!snap || !t) return;
    if (state.busy) {
      body.innerHTML = `<div class="empty-note" role="status">Trading…</div>`;
      restorePickerFocus(body, pickerFocus);
      return;
    }
    const rows = snap.trades || [];
    const tradeMap = new Map(rows.map((r) => [r.give, r]));
    t.tradeMap = tradeMap;

    if (!rows.length) {
      body.innerHTML = `<div class="empty-note">No bank or port trade is available right now.</div>`;
      return;
    }

    const human = snap.players.find((p) => !p.isBot) || { resources: [0, 0, 0, 0, 0] };
    const hand = human.resources || [0, 0, 0, 0, 0];
    const usedCards = (res) => {
      const row = tradeMap.get(res);
      if (!row) return 0;
      return t.gives.filter((g) => g === res).length * row.count;
    };

    const givePileHtml = t.gives.length
      ? t.gives.map((res, idx) => {
          const pal = RES[res];
          const row = tradeMap.get(res);
          const qty = row ? row.count : 4;
          return `<button type="button" class="trade-pile-card" data-trade-rm-give="${idx}"
            style="--card-hi:${pal.hi};--card-lo:${pal.lo}" title="Click to remove ${qty} × ${pal.name}">
            <span class="tpc-qty">${qty}×</span>
            <span class="tpc-rm">×</span>
            <svg><use href="#${pal.icon}"/></svg>
            <span class="tpc-name">${pal.name}</span>
          </button>`;
        }).join("")
      : `<div class="trade-pile-empty">Add cards to give</div>`;

    const needGets = t.gives.length;
    const getSlotsHtml = needGets === 0
      ? `<div class="trade-pile-empty">Select give first</div>`
      : Array.from({ length: needGets }, (_, idx) => {
          const res = t.gets[idx];
          if (!res) return `<div class="trade-pile-empty">Pick ${idx + 1}</div>`;
          const pal = RES[res];
          return `<button type="button" class="trade-pile-card" data-trade-rm-get="${idx}"
            style="--card-hi:${pal.hi};--card-lo:${pal.lo}" title="Click to remove ${pal.name}">
            <span class="tpc-qty">1×</span>
            <span class="tpc-rm">×</span>
            <svg><use href="#${pal.icon}"/></svg>
            <span class="tpc-name">${pal.name}</span>
          </button>`;
        }).join("");

    const portRates = playerPortRates(snap);
    const giveCardsHtml = RESOURCES.map((res, idx) => {
      const pal = RES[res];
      const have = hand[idx] || 0;
      const row = tradeMap.get(res);
      const rate = row ? row.count : portRates[res];
      const used = usedCards(res);
      const remaining = have - used;
      const canAdd = Boolean(row && remaining >= rate);
      const lots = t.gives.filter((g) => g === res).length;
      return `<button type="button" class="picker-card-btn${lots ? " selected" : ""}" data-trade-add-give="${res}"
        style="--card-hi:${pal.hi};--card-lo:${pal.lo}" ${canAdd ? "" : "disabled"}
        title="${row ? `Give ${rate} ${pal.name} (${remaining} left in hand)` : `Need ${rate} ${pal.name} to trade (have ${have})`}">
        <span class="pc-rate${rate < 4 ? " port" : ""}">${rate}:1</span>
        ${lots ? `<span class="pc-badge">-${lots * rate}</span>` : `<span class="pc-badge" style="background:#334155;color:#fff">${have}</span>`}
        <svg><use href="#${pal.icon}"/></svg>
        <span class="pc-name">${pal.name}</span>
      </button>`;
    }).join("");

    const getCardsHtml = RESOURCES.map((res) => {
      const pal = RES[res];
      const canAdd = needGets > 0 && t.gets.length < needGets && canCompleteTrade(t.gives, [...t.gets, res], tradeMap);
      const canSwap = needGets === 1 && t.gets.length === 1 && t.gets[0] !== res && canCompleteTrade(t.gives, [res], tradeMap);
      const ok = canAdd || canSwap;
      const pickedCnt = t.gets.filter((g) => g === res).length;
      return `<button type="button" class="picker-card-btn${pickedCnt ? " selected" : ""}" data-trade-add-get="${res}"
        style="--card-hi:${pal.hi};--card-lo:${pal.lo}" ${ok ? "" : "disabled"}
        title="${canSwap ? `Switch to ${pal.name}` : canAdd ? `Receive 1 ${pal.name}` : pickedCnt ? `Selected: ${pal.name}` : "Add cards to give first"}">
        ${pickedCnt ? `<span class="pc-badge">+${pickedCnt}</span>` : ""}
        <svg><use href="#${pal.icon}"/></svg>
        <span class="pc-name">${pal.name}</span>
      </button>`;
    }).join("");

    const pairs = needGets > 0 && t.gets.length === needGets ? matchTradePairs(t.gives, t.gets, tradeMap) : null;

    body.innerHTML = `
      <div class="trade-tray">
        <div class="trade-side">
          <span class="trade-side-lbl">You give</span>
          <div class="trade-pile">${givePileHtml}</div>
        </div>
        <div class="trade-arrow-lg">→</div>
        <div class="trade-side">
          <span class="trade-side-lbl">You get ${needGets ? `(${t.gets.length}/${needGets})` : ""}</span>
          <div class="trade-pile">${getSlotsHtml}</div>
        </div>
      </div>

      <div class="trade-section-lbl">
        <span>1. Add cards to trade</span>
        <small>Click a card to add your port rate</small>
      </div>
      <div class="card-picker-5">${giveCardsHtml}</div>

      <div class="trade-section-lbl">
        <span>2. Choose what you get</span>
        <small>${needGets ? `Pick ${needGets} card${needGets === 1 ? "" : "s"} from the bank` : "Add cards above first"}</small>
      </div>
      <div class="card-picker-5">${getCardsHtml}</div>

      <div class="yop-footer">
        <button type="button" class="ghost small-dark" id="tradeClearBtn" ${t.gives.length || t.gets.length ? "" : "disabled"}>Clear</button>
        <button type="button" class="yop-confirm" id="tradeConfirmBtn" ${pairs ? "" : "disabled"}>
          ${pairs ? `Confirm trade (${pairs.length}×)` : "Confirm trade"}
        </button>
      </div>`;

    for (const btn of $$("[data-trade-add-give]")) {
      btn.onclick = () => {
        t.gives.push(btn.dataset.tradeAddGive);
        renderTrade();
      };
    }
    for (const btn of $$("[data-trade-rm-give]")) {
      btn.onclick = () => {
        t.gives.splice(Number(btn.dataset.tradeRmGive), 1);
        while (t.gets.length > t.gives.length || !canCompleteTrade(t.gives, t.gets, t.tradeMap)) {
          if (!t.gets.length) break;
          t.gets.pop();
        }
        renderTrade();
      };
    }
    for (const btn of $$("[data-trade-add-get]")) {
      btn.onclick = () => {
        const res = btn.dataset.tradeAddGet;
        if (t.gives.length === 1 && t.gets.length === 1) {
          t.gets[0] = res;
        } else {
          t.gets.push(res);
        }
        renderTrade();
      };
    }
    for (const btn of $$("[data-trade-rm-get]")) {
      btn.onclick = () => {
        t.gets.splice(Number(btn.dataset.tradeRmGet), 1);
        renderTrade();
      };
    }
    $("#tradeClearBtn").onclick = () => {
      t.gives = [];
      t.gets = [];
      renderTrade();
    };
    restorePickerFocus(body, pickerFocus, pairs ? "#tradeConfirmBtn" : "[data-trade-add-get]:not(:disabled)");
    $("#tradeConfirmBtn").onclick = async () => {
      if (!pairs || state.busy || state.starting) return;
      let completed = 0;
      state.busy = true;
      renderTurnPill();
      renderControls();
      renderDice();
      renderHand();
      renderCoach();
      renderTrade();
      try {
        for (const [giveRes, getRes] of pairs) {
          const freshRows = (state.snap && state.snap.trades) || [];
          const row = freshRows.find((r) => r.give === giveRes);
          const ask = row && row.get.find((x) => x.resource === getRes);
          if (!ask) throw new Error("The remaining trade is no longer available.");
          const nextSnap = await api("/api/action", {
            game: gameId(),
            index: ask.index,
            revision: state.snap.revision,
            expectedType: "MARITIME_TRADE",
          });
          state.mode = null;
          applySnapshot(nextSnap);
          completed += 1;
        }
        closeLegacyModal($("#tradeModal"));
      } catch (error) {
        const remaining = pairs.slice(completed);
        state.trade = { gives: remaining.map(([give]) => give), gets: remaining.map(([, get]) => get),
          tradeMap: new Map((state.snap?.trades || []).map((row) => [row.give, row])) };
        toast(`${completed ? `${completed} trade${completed === 1 ? "" : "s"} completed. ` : ""}${error.message}`, true);
      } finally {
        state.busy = false;
        refreshInteractivePanels();
        if ($("#tradeModal").classList.contains("open")) renderTrade();
      }
    };
  }

  // ---------------------------------------------------------------- winner

  function updateWinnerRecordBanner() {
    if (TRAINING) return;
    const el = $("#winnerRecord");
    if (!el || !$("#winnerModal").classList.contains("open")) return;
    if (state.user && state.stats) {
      const g = state.stats.games;
      const wr = g.winRate != null ? ` (${Math.round(g.winRate * 1000) / 10}%)` : "";
      el.textContent = `Overall record: ${g.wins}–${g.losses}${wr}`;
      el.classList.remove("hidden");
      $("#winnerStatsBtn").classList.remove("hidden");
    } else {
      el.classList.add("hidden");
      $("#winnerStatsBtn").classList.add("hidden");
    }
  }

  function renderPendingMatch(match) {
    if (!match || !match.leg1) return;
    state.pendingMatch = match;
    state.winnerId = `pending:${match.id}`;
    const l1 = match.leg1;
    const humanColor = l1.humanSeat === 0 ? "red" : "blue";
    const botColor = l1.humanSeat === 0 ? "blue" : "red";
    const nextSeatCopy = l1.humanSeat === 0
      ? "Clairo goes first as Red."
      : "You go first as Red.";
    const nextLegBtn = $("#nextLegBtn");
    const rematchBtn = $("#rematchBtn");

    $("#turnPillText").textContent = "Game 2 of 2 waiting";
    $("#promptPanel").innerHTML = `
      <div class="prompt-top">
        <span class="prompt-kicker">Clairo · 1v1</span>
        <span class="prompt-sub">Paired match · Game 2 of 2</span>
      </div>
      <div class="prompt-title">Game 2 is waiting</div>`;
    $("#controlsPanel").innerHTML = `<div class="dock-note">Finish Game 2 on the same board with flipped seats.</div>`;

    $("#winnerScore").innerHTML = `
      <div class="score-box ${humanColor}"><span>You (Game 1 · ${PLAYER[humanColor].name})</span><b>${l1.humanVp}</b></div>
      <div class="score-box ${botColor}"><span>Clairo (Game 1 · ${PLAYER[botColor].name})</span><b>${l1.botVp}</b></div>`;
    $("#winnerTitle").textContent = "Game 2 of 2 waiting";
    $("#winnerSub").textContent = `Your paired match is waiting on the same board with flipped seats — ${nextSeatCopy}`;
    nextLegBtn.textContent = "Play Game 2 (Flipped)";
    nextLegBtn.classList.remove("hidden");
    rematchBtn.classList.add("hidden");
    openLegacyModal("winnerModal");
    if (!TRAINING) refreshMe();
  }

  function renderWinner() {
    const snap = state.snap;
    if (!snap) return;
    if (!snap.turn.over) {
      closeLegacyModal($("#winnerModal"));
      state.winnerId = null;
      return;
    }
    if (state.winnerId === snap.id) return;
    state.winnerId = snap.id;
    const human = snap.players.find((player) => !player.isBot);
    const bot = snap.players.find((player) => player.isBot);
    const won = Boolean(snap.turn.humanWon);
    const match = snap.match || {};
    const nextLegBtn = $("#nextLegBtn");
    const rematchBtn = $("#rematchBtn");

    $("#winnerScore").innerHTML = `
      <div class="score-box ${human.color}"><span>You (${PLAYER[human.color].name})</span><b>${human.vp}</b></div>
      <div class="score-box ${bot.color}"><span>Clairo (${PLAYER[bot.color].name})</span><b>${bot.vp}</b></div>`;

    $("#winnerTitle").textContent = won
      ? "You win"
      : (snap.turn.afkForfeited ? "Forfeited (AFK)" : (snap.turn.resigned ? "Game resigned" : "Clairo wins"));

    if (match.canNextLeg) {
      const nextSeatCopy = human.seat === 0 ? "Clairo goes first as Red." : "You go first as Red.";
      $("#winnerSub").textContent = `Next game uses the same board with flipped seats — ${nextSeatCopy}`;
      nextLegBtn.textContent = "Play Game 2 (Flipped)";
      nextLegBtn.classList.remove("hidden");
      rematchBtn.classList.add("hidden");
    } else {
      $("#winnerSub").textContent = match.paired && match.leg === 2
        ? "Both sides of this board are complete."
        : "";
      nextLegBtn.classList.add("hidden");
      rematchBtn.textContent = TRAINING ? "Play again" : "New game";
      rematchBtn.classList.remove("hidden");
    }

    openLegacyModal("winnerModal");
    refreshMe();
  }

  // ---------------------------------------------------------------- modal helpers

  let resetOpener = null;
  const modalOpeners = new WeakMap();
  const focusableSelector = "button, input, select, textarea, a[href], [tabindex]";

  function usableFocusTarget(element) {
    return Boolean(element && element.isConnected !== false && !element.disabled && !element.hidden
      && (!element.getClientRects || element.getClientRects().length));
  }

  function restoreControlFocus(opener, fallback = $("#newGameBtn")) {
    const target = opener !== document.body && usableFocusTarget(opener) ? opener
      : usableFocusTarget(fallback) ? fallback : $("#newGameBtn");
    if (usableFocusTarget(target)) target.focus();
  }

  function modalFocusTargets(modal) {
    return Array.from(modal.querySelectorAll(focusableSelector))
      .filter(element => usableFocusTarget(element) && element.tabIndex !== -1);
  }

  function openLegacyModal(id) {
    const modal = $("#" + id);
    if (modal.classList.contains("open")) return;
    modalOpeners.set(modal, document.activeElement);
    for (const other of $$(".modal.open")) if (other !== modal) closeLegacyModal(other, false);
    modal.classList.add("open");
    const first = modalFocusTargets(modal)[0] || modal;
    first.focus();
  }

  function closeLegacyModal(modal, restore = true) {
    if (!modal.classList.contains("open")) return;
    const containedFocus = modal.contains(document.activeElement);
    modal.classList.remove("open");
    if (restore && containedFocus) restoreControlFocus(modalOpeners.get(modal), modal.id === "tradeModal" ? $("#tradeBtn") : $("#newGameBtn"));
    modalOpeners.delete(modal);
  }

  function handleModalKeyboard(event) {
    const modal = $$(".modal.open").at(-1);
    if (!modal) return false;
    if (event.key === "Tab") {
      const targets = modalFocusTargets(modal);
      const index = targets.indexOf(document.activeElement);
      if (!targets.length) { event.preventDefault(); modal.focus(); }
      else if (index < 0 || (event.shiftKey ? index === 0 : index === targets.length - 1)) {
        event.preventDefault();
        targets[event.shiftKey ? targets.length - 1 : 0].focus();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (!["winnerModal", "authModal"].includes(modal.id)) closeLegacyModal(modal);
    }
    return true;
  }

  // Rebuilding a card picker should keep keyboard users in the same choice.
  function capturePickerFocus(container) {
    const active = document.activeElement;
    if (!active || !container.contains(active)) return null;
    if (active.id) return "#" + active.id;
    for (const attribute of ["data-hand-dev", "data-hand-trade", "data-build", "data-discard-card", "data-minus", "data-yop-add", "data-yop-remove", "data-monopoly-resource",
      "data-trade-add-give", "data-trade-add-get", "data-trade-rm-give", "data-trade-rm-get"]) {
      if (active.hasAttribute(attribute)) return `[${attribute}="${active.getAttribute(attribute)}"]`;
    }
    return null;
  }

  function restorePickerFocus(container, selector, preferred = null) {
    if (!selector) return;
    const previous = container.querySelector(selector);
    const next = preferred && container.querySelector(preferred);
    const target = usableFocusTarget(previous) ? previous : usableFocusTarget(next) ? next
      : Array.from(container.querySelectorAll(focusableSelector)).find(usableFocusTarget);
    if (target) target.focus();
    else container.closest?.(".modal")?.querySelector("[data-close]")?.focus();
  }

  function closeAllModals() {
    if ($("#resetPane").open) $("#resetPane").close();
    if ($("#reviewPane").open) $("#reviewPane").close();
    for (const modal of $$(".modal")) closeLegacyModal(modal, false);
  }

  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
  }

  function setCostsOpen(open, restoreFocus = true) {
    const popover = $("#costsPopover"), button = $("#costsBtn");
    if (!popover || !button) return;
    const wasOpen = !popover.classList.contains("hidden");
    const focusedInside = popover.contains(document.activeElement);
    popover.classList.toggle("hidden", !open);
    button.setAttribute("aria-expanded", String(open));
    if (wasOpen && !open && restoreFocus && focusedInside) button.focus();
  }

  // ---------------------------------------------------------------- boot

  function bind() {
    $("#intersectionIdsBtn").onclick = () => setIntersectionIds(!state.showIntersectionIds);
    $("#reviewShowIds").onclick = () => { $("#reviewPane").close(); setIntersectionIds(true); $("#intersectionIdsBtn").focus(); };
    $("#coachReviewTab").onclick = openDecisionReview;
    $("#practiceReviewBtn").onclick = () => { const opener = document.activeElement; closeAllModals(); openDecisionReview(opener); };
    $("#reviewClose").onclick = () => $("#reviewPane").close();
    $("#reviewPane").addEventListener("close", () => { restoreControlFocus(reviewOpener); reviewOpener = null; });
    $("#reviewDownload").onclick = downloadDecisionReview;
    $("#authForm").addEventListener("submit", submitAuth);
    for (const tab of $$("[data-auth-tab]")) {
      tab.onclick = () => setAuthMode(tab.dataset.authTab);
    }
    $("#accountBtn").onclick = () => (state.user ? openStatsModal() : openAuthModal("login"));
    $("#logoutBtn").onclick = logout;
    $("#newGameBtn").onclick = requestNewMatch;
    $("#resetClose").onclick = closeResetPane;
    $("#resetCancel").onclick = closeResetPane;
    $("#resetPane").addEventListener("close", () => {
      restoreControlFocus(resetOpener);
      resetOpener = null;
    });
    $("#resetPane").addEventListener("cancel", (event) => {
      if (state.starting) event.preventDefault();
    });
    $("#restartBoardBtn").onclick = () => {
      const seed = resetBoardSeed();
      if (seed !== null) return startMatch({ fromReset: true, seed });
    };
    $("#freshBoardBtn").onclick = () => startMatch({ fromReset: true });
    if ($("#presetSelect")) {
      $("#presetSelect").addEventListener("change", async (e) => {
        const nextIdx = Number(e.target.value);
        const nextPreset = state.presets[nextIdx];
        if (!nextPreset) return;
        const prevIdx = state.selectedPreset;
        if (state.snap && !state.snap.turn.over) {
          if (!window.confirm(`Switch bot to ${nextPreset.name} and start a new match? The current unfinished game will not be recorded.`)) {
            e.target.value = String(prevIdx);
            return;
          }
        }
        state.selectedPreset = nextIdx;
        if (state.user) await startMatch();
      });
    }
    $("#rematchBtn").onclick = TRAINING ? requestNewMatch : startMatch;
    $("#nextLegBtn").onclick = () => {
      const game = state.snap ? state.snap.id : null;
      const matchId = (state.snap && state.snap.match && state.snap.match.id)
        || (state.pendingMatch && state.pendingMatch.id)
        || null;
      if (game || matchId) playNextLeg({ game, matchId });
    };
    $("#winnerStatsBtn").onclick = openStatsModal;
    $("#board").addEventListener("click", onBoardClick);
    $("#board").addEventListener("keydown", onBoardKeydown);
    if ($("#sidebarResignBtn")) $("#sidebarResignBtn").onclick = resignGame;
    if ($("#costsBtn") && $("#costsPopover")) {
      setCostsOpen(!$("#costsPopover").classList.contains("hidden"), false);
      $("#costsBtn").onclick = () => setCostsOpen($("#costsPopover").classList.contains("hidden"));
      if ($("#closeCostsBtn")) $("#closeCostsBtn").onclick = () => setCostsOpen(false);
      document.addEventListener("pointerdown", (e) => {
        const pop = $("#costsPopover");
        if (!pop.classList.contains("hidden") && !pop.contains(e.target) && !$("#costsBtn").contains(e.target)) {
          setCostsOpen(false, false);
        }
      });
    }

    for (const button of $$("[data-close]")) {
      button.onclick = () => closeLegacyModal($("#" + button.dataset.close));
    }
    for (const modal of $$(".modal")) {
      modal.addEventListener("pointerdown", (event) => {
        if (event.target === modal && !["winnerModal", "authModal"].includes(modal.id)) {
          closeLegacyModal(modal);
        }
      });
    }

    // Colonist-style keyboard shortcuts (Space Roll/End, R/S/C Build, T Trade, D Dev, K Knight, Esc Cancel)
    document.addEventListener("keydown", (event) => {
      if ($("#reviewPane").open || $("#resetPane").open) return;
      if (handleModalKeyboard(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape" && $("#costsPopover") && !$("#costsPopover").classList.contains("hidden")) {
        event.preventDefault();
        setCostsOpen(false);
        return;
      }
      const tag = (event.target && event.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((event.key === " " || event.key === "Enter") && event.target.closest("button, a, summary, [role='button']")) return;
      if (event.repeat && [" ", "r", "s", "c", "t", "d", "k"].includes(event.key.toLowerCase())) {
        event.preventDefault();
        return;
      }
      if (event.key === "Escape") {
        let handled = false;
        for (const id of ["tradeModal", "pickerModal", "statsModal"]) {
          const m = $("#" + id);
          if (m && m.classList.contains("open")) { closeLegacyModal(m); handled = true; }
        }
        if (!handled && state.mode) {
          state.mode = null;
          renderBoard();
          renderControls();
          renderTimer();
        }
        return;
      }
      if ($$(".modal.open").length > 0 || !state.snap || !state.snap.turn.humanTurn || state.snap.turn.over || state.busy) return;
      const key = event.key.toLowerCase();
      if (event.code === "Space") {
        const roll = actionOf("ROLL");
        if (roll) { event.preventDefault(); sendAction(roll.index); return; }
        const end = !state.mode ? actionOf("END_TURN") : null;
        if (end) { event.preventDefault(); sendAction(end.index); return; }
      } else if (key === "r" && hasAction("BUILD_ROAD") && targetCount("BUILD_ROAD")) {
        state.mode = state.mode === "road" ? null : "road";
        renderBoard(); renderControls(); renderTimer();
      } else if (key === "s" && hasAction("BUILD_SETTLEMENT") && targetCount("BUILD_SETTLEMENT")) {
        state.mode = state.mode === "settlement" ? null : "settlement";
        renderBoard(); renderControls(); renderTimer();
      } else if (key === "c" && hasAction("BUILD_CITY") && targetCount("BUILD_CITY")) {
        state.mode = state.mode === "city" ? null : "city";
        renderBoard(); renderControls(); renderTimer();
      } else if (key === "t" && state.snap.trades && state.snap.trades.length) {
        openTrade();
      } else if (key === "d" && hasAction("BUY_DEVELOPMENT_CARD")) {
        const buy = actionOf("BUY_DEVELOPMENT_CARD");
        if (buy) sendAction(buy.index);
      } else if (key === "k" && hasAction("PLAY_KNIGHT_CARD")) {
        const knight = actionOf("PLAY_KNIGHT_CARD");
        if (knight) sendAction(knight.index);
      }
    });
  }

  async function restorePracticeGame(saved = state.pendingPracticeSave, stateless = state.pendingPracticeStateless) {
    if (state.starting || state.busy || saved == null) return false;
    state.pendingPracticeSave = saved;
    state.pendingPracticeStateless = stateless;
    state.stateless = stateless;
    state.starting = true;
    state.startupError = "";
    syncResetControls();
    showLoadingBoard("Restoring saved game…");
    renderCoach();
    try {
      let snap, expectedId;
      if (stateless) {
        const record = JSON.parse(saved);
        if (!record || typeof record !== "object" || !validPracticeReplay(record.resume)) throw new Error("Invalid practice save.");
        expectedId = record.resume.id;
        snap = await api("/api/state", {resume:record.resume});
        if (!validSnapshot(snap)) throw new Error("Incomplete restored game.");
        snap.coachReviews = [...savedReviews(record.reviews, snap.revision), ...savedReviews(snap.coachReviews, snap.revision)];
        snap.events = [...savedEvents(record.events), ...savedEvents(snap.events)].slice(-90);
      } else {
        expectedId = saved;
        snap = await api(`/api/state?game=${encodeURIComponent(saved)}`);
      }
      if (!validSnapshot(snap) || !snap.training || snap.id !== expectedId) throw new Error("The saved game could not be restored.");
      closeAllModals();
      applySnapshot(snap);
      state.pendingPracticeSave = null;
      state.pendingPracticeStateless = false;
      state.startupError = "";
      return true;
    } catch (error) {
      state.startupError = `Couldn't restore your saved game. ${error.message}`;
      if (!state.snap) {
        document.body.classList.remove("has-evaluation", "your-turn");
        $("#turnPillText").textContent = "Saved game unavailable";
        $("#promptPanel").innerHTML = `<div class="prompt-title">Saved game unavailable</div>`;
        $("#controlsPanel").innerHTML = `<div class="dock-note" role="alert">Couldn't restore your game.</div><button id="retrySavedGame" class="col-cta">Retry saved game</button>`;
        $("#retrySavedGame").onclick = () => restorePracticeGame();
      }
      return false;
    } finally {
      state.starting = false;
      refreshInteractivePanels();
      if (!document.activeElement || document.activeElement === document.body || document.activeElement.isConnected === false) {
        if (state.snap) {
          const targets = [...$("#board").querySelectorAll("[data-kind]")];
          if (targets.length) focusBoardTarget(targets.find(target => target.tabIndex === 0) || targets[0], targets);
          else restoreControlFocus(null, modalFocusTargets($("#controlsPanel"))[0]);
        } else if (state.pendingPracticeSave != null) $("#retrySavedGame").focus();
      }
    }
  }

  async function initializePracticeGame() {
    let saved;
    try {
      saved = localStorage.getItem(state.stateless ? "clairoPracticeSave" : "clairoPractice");
      if (!state.configLoaded) {
        const publicSave = localStorage.getItem("clairoPracticeSave");
        if (publicSave != null && publicSave !== "") { saved = publicSave; state.stateless = true; }
      }
    } catch (_) {}
    if (saved != null && saved !== "") await restorePracticeGame(saved, state.stateless);
    else await startMatch();
  }

  async function boot() {
    bind();
    await loadConfig();
    if (TRAINING) {
      document.body.classList.add("training");
      document.title = "Clairo Catan Trainer";
      $("#coachPanel").classList.remove("hidden");
      $("#practiceReviewBtn").classList.remove("hidden");
      $("#accountBtn").classList.add("hidden");
      $("#presetSelect").classList.add("hidden");
      syncTrainingLink();
      $("#newGameBtn").textContent = "Reset";
      $("#newGameBtn").title = "Restart this board or deal a new one";
      $("#newGameBtn").setAttribute("aria-haspopup", "dialog");
      $("#newGameBtn").setAttribute("aria-controls", "resetPane");
      $(".brand-copy b").textContent = "CLAIRO";
      $(".brand-copy span").textContent = "CATAN PRACTICE";
      await initializePracticeGame();
    } else {
      await refreshMe();
      if (!state.user) {
      openAuthModal("login");
      } else {
        await resumeOrStartMatch();
      }
    }
    const pollLoop = async () => {
      await poll();
      const fast = state.snap && state.snap.bot && state.snap.bot.thinking;
      setTimeout(pollLoop, fast ? 380 : 850);
    };
    if (!state.stateless) setTimeout(pollLoop, 450);
    setInterval(renderTimer, 100);
  }

  boot();
})();
