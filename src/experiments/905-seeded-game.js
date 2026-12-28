// Run one deterministic engine game with a no-peek autopilot policy.
// The engine owns the true deck; the solver receives only deckCount and visible cards.
const crypto = require('node:crypto');
const seed = Number(process.argv[2] || 1) >>> 0;
const skills = (process.argv[3] || '123,132,164,141').split(',').map(Number);
const mode = process.argv[4] || 'baseline';
const expansionBudget = Number(process.env.QS_905_EXPANSION_BUDGET || 0);
const sharedSamples = Number(process.env.QS_905_SHARED_SAMPLES || 15);
const traceEnabled = process.env.QS_905_TRACE === '1';

if (!['baseline', 'sampled', 'shared', 'draw-replan', 'root-frontier', 'draw-boundary', 'draw-resource', 'productive-restoration', 'skill-buff', 'empty-hand-draw', 'stalled-hand-draw', 'resource-bridge', 'restoration-deadline', 'restoration-yield', 'draw-efficiency', 'goal-probability', 'goal-memoization', 'goal-integrated', 'survival-aware', 'survival-rescue', 'survival-progress', 'survival-two-play', 'survival-two-play-bound', 'survival-two-play-floor-bound', 'draw-dominance-bound'].includes(mode)) throw new Error('unsupported isolated 905 experiment mode');
if (mode === 'sampled') process.env.QS_905_SAMPLED = '1';
else delete process.env.QS_905_SAMPLED;
if (mode === 'goal-memoization') process.env.QS_905_GOAL_MEMOIZE = '1';
else delete process.env.QS_905_GOAL_MEMOIZE;
if (mode === 'goal-integrated') {
  process.env.QS_905_GOAL_INTEGRATED = '1';
  process.env.QS_905_GOAL_LIMIT = '128';
} else {
  delete process.env.QS_905_GOAL_INTEGRATED;
  delete process.env.QS_905_GOAL_LIMIT;
}

const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const AP = mode === 'goal-integrated' ? require('./905-autopilot-goal-integrated.js')
  : mode === 'skill-buff' ? require('./905-autopilot-core-corrected.js')
  : require('../autopilot_core.js');
const LIVE = require('../solver_live.js');
const SHARED = ['shared', 'root-frontier', 'draw-boundary', 'draw-resource', 'productive-restoration'].includes(mode) ? require('./905-shared-root.js') : null;
const ROOT_FRONTIER = mode === 'root-frontier' ? require('./905-root-frontier.js') : null;
const DRAW_BOUNDARY = mode === 'productive-restoration' ? require('./905-productive-restoration.js')
  : mode === 'draw-resource' ? require('./905-draw-resource.js')
  : mode === 'draw-boundary' ? require('./905-draw-boundary.js') : null;
const EMPTY_HAND_DRAW = ['goal-probability','goal-memoization','goal-integrated'].includes(mode) ? require('./905-goal-probability.js')
  : mode === 'survival-two-play-floor-bound' ? require('./905-two-play-floor-bound.js')
  : mode === 'draw-dominance-bound' ? require('./905-draw-dominance-bound.js')
  : mode === 'survival-two-play-bound' ? require('./905-two-play-bound.js')
  : mode === 'survival-two-play' ? require('./905-two-play-progress.js')
  : mode === 'survival-progress' ? require('./905-survival-progress.js')
  : mode === 'survival-rescue' ? require('./905-survival-rescue.js')
  : mode === 'survival-aware' ? require('./905-survival-aware.js')
  : mode === 'draw-efficiency' ? require('./905-draw-efficiency.js')
  : mode === 'restoration-yield' ? require('./905-restoration-yield.js')
  : mode === 'restoration-deadline' ? require('./905-restoration-deadline.js')
  : mode === 'resource-bridge' ? require('./905-resource-bridge.js')
  : mode === 'stalled-hand-draw' ? require('./905-stalled-hand-draw.js')
  : mode === 'empty-hand-draw' ? require('./905-empty-hand-draw.js') : null;
const replay = process.env.QS_905_REPLAY
  ? JSON.parse(require('node:fs').readFileSync(process.env.QS_905_REPLAY, 'utf8')) : null;
const X = B.X;

// The offline engine package has no browser localStorage. These reads only
// affect victory/defeat presentation and never affect game rules.
X.Savedata.prototype.get = () => ({});
X.Savedata.hardSkillStatus = () => false;

function makeRng(initialSeed) {
  let s = (initialSeed || 1) >>> 0;
  const random = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  // Used by the paired-game audit only; never placed in solver snapshots.
  random.getState = () => s;
  random.setState = next => { s = Number(next) >>> 0; };
  return random;
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const gameRandom = makeRng(seed);
const solverRandom = makeRng(seed ^ 0x9e3779b9);
let activeRandom = gameRandom;
const originalRandom = Math.random;
Math.random = () => activeRandom();

let expandedNodes = 0;
let generatedMoves = 0;
let budgetExhausted = false;
let sharedDecisions = 0;
let sharedOverrides = 0;
let sharedScenarioNodes = 0;
let sharedTransitions = 0;
let sharedElapsedMs = 0;
const sharedEvents = [];
let drawReplans = 0;
const drawReplanEvents = [];
let rootFrontierSearches = 0;
let rootFrontierClears = 0;
let rootFrontierLastSummary = null;
let drawBoundaryCount = 0;
let expandedBoundaryNodes = 0;
let selectedDrawBoundaries = 0;
const actionTrace = [];
const emptyHandDrawEvents = [];
let emptyHandDrawChecks = 0;
let emptyHandDrawOverrides = 0;
let rootPlan = { questId: 0, turn: 0, steps: [] };
const originalExpand = S6.expandPlays;
S6.expandPlays = function countedExpand(state) {
  if (expansionBudget > 0 && expandedNodes >= expansionBudget) {
    budgetExhausted = true;
    const err = new Error('Quest 905 experiment expansion budget exhausted');
    err.code = 'QS_905_EXPANSION_BUDGET';
    throw err;
  }
  expandedNodes++;
  const moves = originalExpand(state);
  generatedMoves += moves.length;
  return moves;
};

function buffMap(buffState) {
  const out = {};
  for (const buff of (buffState && buffState.buffs) || []) {
    const key = buff.master.key;
    out[key] = (out[key] || 0) + (buff.effectValue != null ? buff.effectValue : (buff.value || 1));
  }
  return out;
}

function cardSnap(card) {
  const suit = Array.isArray(card.suits) ? card.suits[0] : card.suits;
  return {
    n: card.n, s: suit, suits: Array.isArray(card.suits) ? card.suits.slice() : [suit],
    sq: !!(card.options && card.options.square), em: !!(card.options && card.options.ember),
    cu: !!(card.options && card.options.curse), pu: !!(card.options && card.options.purify),
    mana: card.manaValue || 0,
  };
}

function snapshot(state) {
  const hp = state.player.breakConditions[0];
  return {
    questId: state.questId, phase: state.phase, turn: state.turn,
    sendCount: state.sendCardCountThisTurn || 0,
    playerHand: state.player.hand.cards.map(cardSnap),
    boardCards: state.board.cards.map(cardSnap),
    deck: [], deckCount: state.deck.cards.length,
    discard: state.discard.cards.map(cardSnap),
    skillIds: state.player.skillIds.slice(), playerSkills: state.playerSkills.slice(),
    usedSkills: { ...state.player.usedSkillCountMap },
    playerBuffs: buffMap(state.player.buffState), enemyBuffs: buffMap(state.enemy.buffState),
    conds: state.enemy.breakConditions.map(c => ({ type: c.type, param1: c.param1,
      max: c.maxCount, remain: c.remainCount })),
    mp: state.player.specialPoint,
    feId: state.quest.field_effect_id,
    enemyAtk: state.enemy.currentAtk,
    hpRemain: hp ? hp.remainCount : null,
    hpMax: hp ? hp.maxCount : null,
    gameResult: state.isGameEnd() ? (state.isWin() ? 'win' : 'lose') : null,
    feInternal: state.fieldEffect && state.fieldEffect.internalState
      ? JSON.parse(JSON.stringify(state.fieldEffect.internalState)) : null,
    feSkillId: state.fieldEffect ? state.fieldEffect.skillId : null,
    feUsed: state.fieldEffect ? state.fieldEffect.usedCount : 0,
  };
}

function applyPlayerCommand(state, controller, cmd) {
  if (!cmd || !cmd.kind) throw new Error('solver returned no command');
  if (cmd.kind === 'play') {
    const cards = state.player.hand.cards;
    let card = cmd.idx != null ? cards[cmd.idx] : null;
    if (!card || card.n !== cmd.n || (cmd.s && card.suits[0] !== cmd.s)) {
      card = cards.find(c => c.n === cmd.n && (!cmd.s || c.suits[0] === cmd.s));
    }
    if (!card) throw new Error('solver play target is absent from visible hand');
    controller.operate('selectCardByCardId', card.id);
    return;
  }
  if (cmd.kind === 'skill' || cmd.kind === 'fe') {
    const card = cmd.target && cmd.target.idx != null
      ? state.player.hand.cards[cmd.target.idx] : null;
    const targetId = card ? card.id : undefined;
    controller.operate(cmd.kind === 'skill' ? 'invokeSkill' : 'invokeFieldEffect',
      cmd.id || (state.fieldEffect && state.fieldEffect.skillId), targetId);
    return;
  }
  if (cmd.kind === 'endTurn') {
    controller.operate('forceTurnEnd');
    return;
  }
  throw new Error('unsupported solver command: ' + cmd.kind);
}

function invokeEnemySkill(state) {
  if (state.enemySkillActivateCountThisTurn >= 1) return;
  const sf = new X.SkillFacade();
  const ids = state.enemy.skillIds || [];
  const candidate = B.md.getBy('skills', 'id', ids)
    .find(sk => sf.canInvoke(state, state.enemy, sk.id, null));
  if (!candidate) return;
  sf.invoke(state, state.enemy, candidate.id, null);
  state.enemySkillActivateCountThisTurn++;
  state.updateScript('enemySkill');
}

async function main() {
  const started = process.hrtime.bigint();
  const state = new X.State(905, skills, 110);
  state.achievement.judge = () => {};
  const controller = new X.Controller(state);
  controller.setup();
  controller.nextPhase();
  controller.nextPhase();
  const initialHand = state.player.hand.cards.map(c => c.n + c.suits[0]);
  if (state.phase !== 'player_select') throw new Error('setup did not reach player_select');
  const initialSnapshot = snapshot(state);
  const initialRngState = gameRandom.getState();
  if (replay && (replay.seed !== seed || JSON.stringify(replay.skills) !== JSON.stringify(skills)
    || replay.initialSnapshotHash !== digest(initialSnapshot) || replay.initialRngState !== initialRngState)) {
    throw new Error('replay initial state/seed/loadout/RNG mismatch');
  }

  let decisions = 0;
  let solverMs = 0;
  let stopReason = 'action-limit';
  for (let guard = 0; guard < 5000 && decisions < 600 && state.turn <= 40; guard++) {
    if (state.isGameEnd()) {
      stopReason = state.isWin() ? 'WIN' : 'LOSE';
      break;
    }
    if (state.phase === 'player_select') {
      const snap = snapshot(state);
      if ((snap.deck || []).length !== 0) throw new Error('no-peek invariant violated');
      const before = process.hrtime.bigint();
      let cmd;
      const integratedSkipsBefore = AP.getDiagnostics ? AP.getDiagnostics().integratedRootSkips : 0;
      if (replay) {
        const recorded = replay.trace[decisions];
        if (!recorded || recorded.stateHash !== digest(snap) || !recorded.action) {
          throw new Error(`replay public state/action mismatch at decision ${decisions}`);
        }
        cmd = recorded.action;
      } else if (budgetExhausted) {
        cmd = { kind: 'endTurn', note: 'shared expansion budget exhausted' };
      } else if (mode === 'root-frontier' || DRAW_BOUNDARY) {
        if (rootPlan.questId === snap.questId && rootPlan.turn === snap.turn && rootPlan.steps.length) {
          const step = rootPlan.steps[0];
          const idx = snap.playerHand.findIndex(card => card.n + card.s === step.key);
          if (idx >= 0) {
            rootPlan.steps.shift();
            const card = snap.playerHand[idx];
            cmd = { kind: 'play', n: card.n, s: card.s, sq: !!card.sq, idx, key: step.key,
              note: 'root-frontier cached continuation' };
          } else {
            rootPlan.steps = [];
          }
        }
        if (!cmd) {
          if (budgetExhausted) {
            // Match the frozen baseline's budget behavior: once no search work
            // remains, end the turn and let the engine finish the same game.
            cmd = { kind: 'endTurn', note: 'shared expansion budget exhausted' };
          } else {
            activeRandom = solverRandom;
            try {
              const searchState = AP.snapToState(snap);
              // Pass the public count only to V6; the baseline and V5 state
              // adapters remain byte-for-byte frozen and see an empty deck.
              if (DRAW_BOUNDARY) searchState.deckCount = snap.deckCount;
              searchState.skillIds = (snap.playerSkills || snap.skillIds || []).filter(id => {
                const skill = B.md.get('skills', id);
                if (!skill || skill.is_instant || skill.is_field_effect) return false;
                if ((snap.mp || 0) < (skill.cost || 0)) return false;
                if (skill.limit_count && ((snap.usedSkills || {})[id] || 0) >= skill.limit_count) return false;
                return !B.skillNeedsTarget(id) || (snap.playerHand || []).length > 0;
              });
              const search = DRAW_BOUNDARY ? DRAW_BOUNDARY.searchTurnDrawBoundary : ROOT_FRONTIER.searchTurnFrontier;
              const result = search(searchState, { ms: 900, beam: 32, maxDepth: 60 });
              const action = result.path && result.path[0];
              cmd = SHARED.toCommand(action, snap) || { kind: 'endTurn', note: 'root-frontier no move' };
              rootFrontierSearches++;
              rootFrontierLastSummary = result.frontierSummary || null;
              drawBoundaryCount += result.boundaries || 0;
              expandedBoundaryNodes += result.expandedBoundaryNodes || 0;
              if (result.drawBoundary > 0) selectedDrawBoundaries++;
              const followingPlays = [];
              for (const step of (result.path || []).slice(1)) {
                if (step.type !== 'play') break;
                followingPlays.push(step);
              }
              rootPlan = { questId: snap.questId, turn: snap.turn,
                steps: action && action.type === 'play' ? followingPlays : [] };
            } catch (error) {
              if (budgetExhausted) cmd = { kind: 'endTurn', note: 'shared expansion budget exhausted' };
              else throw error;
            } finally { activeRandom = gameRandom; }
          }
        }
      } else {
        activeRandom = solverRandom;
        try { cmd = AP.next(snap); }
        finally { activeRandom = gameRandom; }
      }
      const integratedRootPrechecked = AP.getDiagnostics
        ? AP.getDiagnostics().integratedRootSkips > integratedSkipsBefore : false;
      let emptyHandExpectedDraw = null;
      if (EMPTY_HAND_DRAW && !replay && !budgetExhausted) {
        activeRandom = solverRandom;
        const expandedBefore = expandedNodes;
        try {
          const integratedRoot = mode === 'goal-integrated'
            && integratedRootPrechecked;
          const choiceOptions = ['survival-rescue','survival-progress','survival-two-play','survival-two-play-bound','survival-two-play-floor-bound','draw-dominance-bound'].includes(mode)
            ? { remainingBudget: expansionBudget > 0 ? expansionBudget - expandedNodes : Infinity,
              ...(['survival-two-play','survival-two-play-bound','survival-two-play-floor-bound','draw-dominance-bound'].includes(mode)?{reserveBudget:400}:{}) }
            : integratedRoot ? { precheckedNoLegalPlay: true, limit: 128 } : undefined;
          const solverRngState = ['survival-two-play','survival-two-play-bound','survival-two-play-floor-bound','draw-dominance-bound'].includes(mode)
            ? solverRandom.getState() : null;
          let choice;
          try { choice = EMPTY_HAND_DRAW.choose(snap, cmd, choiceOptions); }
          finally {
            if(solverRngState!==null) solverRandom.setState(solverRngState);
          }
          emptyHandDrawChecks += choice.evaluated;
          if (choice.selected) {
            emptyHandDrawOverrides++;
            emptyHandExpectedDraw = choice.selected.drawn;
            cmd = choice.command;
          }
          if (choice.evaluated) emptyHandDrawEvents.push({
            turn: snap.turn, sendCount: snap.sendCount, handCount: snap.playerHand.length,
            mp: snap.mp, deckCount: snap.deckCount, stateHash: digest(snap),
            charged: expandedNodes - expandedBefore, reason: choice.reason,
            selected: choice.selected || null, candidates: choice.candidates,
            ...(choice.boundPruned != null ? { boundPruned: choice.boundPruned,
              lowerBoundExpansions: choice.lowerBoundExpansions,
              exactCandidateExpansions: choice.exactCandidateExpansions,
              floorUnits: choice.floorUnits,
              floorValue: choice.floorValue,
              incumbentOnePlayLowerBound: choice.incumbentOnePlayLowerBound,
              requiredChecks: choice.requiredChecks,
              remainingChecks: choice.remainingChecks,
              reservedBaselineChecks: choice.reservedBaselineChecks } : {}),
            ...(choice.boundProof ? { boundProof: choice.boundProof } : {}),
            ...(choice.v11Selected ? { v11Selected: choice.v11Selected } : {}),
            ...(choice.belief ? { belief: choice.belief, replacesV11: choice.replacesV11 } : {}),
            ...(choice.goalSearch ? { goalSearch: choice.goalSearch } : {}),
            ...(mode === 'goal-integrated' ? { integratedRootPrechecked } : {}),
          });
        } catch (error) {
          if (!budgetExhausted) throw error;
          emptyHandDrawChecks += expandedNodes - expandedBefore;
          emptyHandDrawEvents.push({ turn: snap.turn, sendCount: snap.sendCount,
            handCount: snap.playerHand.length, mp: snap.mp, deckCount: snap.deckCount,
            stateHash: digest(snap), charged: expandedNodes - expandedBefore,
            reason: 'common-budget-exhausted', selected: null });
          cmd = { kind: 'endTurn', note: 'shared expansion budget exhausted' };
        } finally { activeRandom = gameRandom; }
      }
      solverMs += Number(process.hrtime.bigint() - before) / 1e6;
      if (budgetExhausted) cmd = { kind: 'endTurn', note: 'shared expansion budget exhausted' };
      if (mode === 'shared' && !budgetExhausted) {
        const drawSensitive = SHARED.baselineActionHasDraw(snap, cmd);
        const sampleCount = Math.max(3, Math.floor(sharedSamples));
        const hasReserve = expansionBudget <= 0 || expandedNodes + sampleCount + 1 <= expansionBudget;
        if (drawSensitive && hasReserve) {
          const sharedStart = process.hrtime.bigint();
          const beforeNodes = expandedNodes;
          const vote = SHARED.choose(snap, cmd, { samples: sampleCount });
          // choose() counts its visible root via expandPlays; charge each sampled
          // world as one additional root expansion against the same game budget.
          const scenarioNodes = Math.max(0, (vote.nodes || 0) - 1);
          expandedNodes += scenarioNodes;
          sharedScenarioNodes += scenarioNodes;
          sharedTransitions += vote.transitions || 0;
          sharedElapsedMs += Number(process.hrtime.bigint() - sharedStart) / 1e6;
          sharedDecisions++;
          sharedEvents.push({ turn: snap.turn, hand: snap.playerHand.map(card => card.n + card.s),
            baseline: SHARED.commandActionKey(cmd), selected: vote.selectedKey,
            reason: vote.reason, samples: vote.samples, nodes: scenarioNodes,
            scores: vote.scores });
          if (vote.action) {
            const replacement = SHARED.toCommand(vote.action, snap);
            if (replacement && SHARED.actionKey(vote.action) !== SHARED.commandActionKey(cmd)) {
              AP.resetPlan();
              cmd = replacement;
              sharedOverrides++;
            }
          }
          if (budgetExhausted) {
            cmd = { kind: 'endTurn', note: 'shared expansion budget exhausted' };
          }
          // Root action enumeration is separately counted by the wrapped search kernel.
          if (expandedNodes < beforeNodes) throw new Error('shared-root expansion counter regressed');
        }
      }
      const deckBeforeAction = state.deck.cards.length;
      let expectedDraw = emptyHandExpectedDraw;
      if (DRAW_BOUNDARY && !replay) {
        const visible = AP.snapToState(snap);
        visible.deckCount = snap.deckCount;
        expectedDraw = cmd.kind === 'play'
          ? DRAW_BOUNDARY.knownPlayDrawCount(visible, { key: cmd.key })
          : cmd.kind === 'skill'
            ? DRAW_BOUNDARY.knownSkillDrawCount(visible, { id: cmd.id, targetIdx: cmd.target && cmd.target.idx }) : 0;
      }
      const traceBefore = traceEnabled ? {
        turn: snap.turn,
        sendCount: snap.sendCount,
        hand: snap.playerHand.map(card => card.n + card.s),
        hp: snap.hpRemain,
        objectives: snap.conds.map(cond => cond.remain),
        stateHash: digest(snap),
        expandedNodes,
        budgetFallback: budgetExhausted,
        expectedDraw,
      } : null;
      applyPlayerCommand(state, controller, cmd);
      const deckAfterAction = state.deck.cards.length;
      if (expectedDraw != null && expectedDraw !== deckBeforeAction - deckAfterAction) {
        throw new Error(`V6 draw-count mismatch: expected ${expectedDraw}, actual ${deckBeforeAction - deckAfterAction}`);
      }
      if (replay && replay.trace[decisions].stateHashAfter !== digest(snapshot(state))) {
        throw new Error(`replay public state mismatch after decision ${decisions}`);
      }
      if (traceBefore) actionTrace.push({
        ...traceBefore,
        ...(mode === 'goal-integrated' ? { integratedRootPrechecked } : {}),
        action: JSON.parse(JSON.stringify(cmd)),
        command: cmd.kind === 'play' ? `play:${cmd.key || (cmd.n + cmd.s)}`
          : `${cmd.kind}:${cmd.id || ''}`,
        deckBefore: deckBeforeAction,
        deckAfter: deckAfterAction,
        handAfter: state.player.hand.cards.map(card => card.n + card.suits[0]),
        boardCountAfter: state.board.cards.length,
        hpAfter: state.player.breakConditions[0] ? state.player.breakConditions[0].remainCount : null,
        objectivesAfter: state.enemy.breakConditions.map(cond => cond.remainCount),
        stateHashAfter: digest(snapshot(state)),
      });
      if ((mode === 'root-frontier' || DRAW_BOUNDARY) && deckAfterAction < deckBeforeAction) {
        rootPlan.steps = [];
        rootFrontierClears++;
      }
      if (mode === 'draw-replan' && deckAfterAction < deckBeforeAction) {
        // An action revealed new cards. Discard the pre-draw cached suffix and
        // replan from the next public state; never inspect which cards remain hidden.
        AP.resetPlan();
        drawReplans++;
        drawReplanEvents.push({ turn: snap.turn, sendCount: snap.sendCount,
          action: cmd.kind === 'play' ? cmd.key : `${cmd.kind}:${cmd.id || ''}`,
          drawn: deckBeforeAction - deckAfterAction });
      }
      if (EMPTY_HAND_DRAW && emptyHandExpectedDraw != null) AP.resetPlan();
      decisions++;
      continue;
    }
    if (state.phase === 'enemy_skill') invokeEnemySkill(state);
    controller.nextPhase();
  }
  if (state.isGameEnd()) stopReason = state.isWin() ? 'WIN' : 'LOSE';
  const result = {
    questId: 905, seed, skills, mode, result: stopReason,
    engineResult: state.isGameEnd() ? (state.isWin() ? 'WIN' : 'LOSE') : null,
    budgetExhausted,
    noPeek: true,
    visibleOnlyDepth: process.env.QS_NO_PEEK === '1' ? 1 : 60,
    turns: state.turn, decisions,
    finalPhase: state.phase, finalSendCount: state.sendCardCountThisTurn,
    hp: state.player.breakConditions[0] ? state.player.breakConditions[0].remainCount : null,
    objectivesRemaining: state.enemy.breakConditions.map(c => c.remainCount),
    expansionBudget: expansionBudget || null,
    sharedSamples: mode === 'shared' ? sharedSamples : null,
    initialHand,
    initialSnapshot,
    initialSnapshotHash: digest(initialSnapshot),
    initialRngState,
    expandedNodes, generatedMoves,
    shared: mode === 'shared' ? { decisions: sharedDecisions, overrides: sharedOverrides,
      sampledNodes: sharedScenarioNodes, transitions: sharedTransitions,
      elapsedMs: Number(sharedElapsedMs.toFixed(1)), events: sharedEvents } : null,
    drawReplan: mode === 'draw-replan' ? { count: drawReplans, events: drawReplanEvents } : null,
    rootFrontier: mode === 'root-frontier' || DRAW_BOUNDARY ? { searches: rootFrontierSearches,
      drawClears: rootFrontierClears, lastSummary: rootFrontierLastSummary } : null,
    drawBoundary: DRAW_BOUNDARY ? { boundaries: drawBoundaryCount,
      selected: selectedDrawBoundaries, expandedBoundaryNodes } : null,
    emptyHandDraw: EMPTY_HAND_DRAW ? { checks: emptyHandDrawChecks,
      overrides: emptyHandDrawOverrides, events: emptyHandDrawEvents } : null,
    replayVerified: replay ? decisions === replay.decisions && stopReason === replay.engineResult
      && state.turn === replay.turns && state.player.breakConditions[0].remainCount === replay.hp
      && JSON.stringify(state.enemy.breakConditions.map(c => c.remainCount)) === JSON.stringify(replay.objectivesRemaining) : null,
    trace: traceEnabled ? actionTrace : undefined,
    solverMs: Number(solverMs.toFixed(1)),
    elapsedMs: Number((Number(process.hrtime.bigint() - started) / 1e6).toFixed(1)),
  };
  Math.random = originalRandom;
  console.log(JSON.stringify(result, null, 2));
}

main().catch(err => {
  Math.random = originalRandom;
  console.error(err.stack || err);
  process.exitCode = 1;
});
