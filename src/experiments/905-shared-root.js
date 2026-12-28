// Shared-root information-set selector for isolated Quest 905 experiments.
// It evaluates every legal root action over common hidden-deck samples, then
// replaces the baseline first action only when the paired mean gain clears a
// two-standard-error threshold. No actual deck order enters this module.
const AP = require('../autopilot_core.js');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const S8 = require('../solver8.js');
const LIVE = require('../solver_live.js');
const { CN } = B;

const DEFAULT_SAMPLES = 15;

function makePool(snap) {
  const pool = [];
  for (let n = 1; n <= 10; n++) {
    for (const suit of ['s', 'h']) {
      pool.push({ n, s: suit, o: {}, mana: 0 }, { n, s: suit, o: {}, mana: 0 });
    }
  }
  const known = [...(snap.playerHand || []), ...(snap.boardCards || []), ...(snap.discard || [])];
  for (const card of known) {
    const suit = (card.suits && card.suits.length) ? card.suits[0] : card.s;
    const index = pool.findIndex(candidate => candidate.n === card.n && candidate.s === suit);
    if (index >= 0) pool.splice(index, 1);
  }
  return pool;
}

function makeRandom(snap) {
  let seed = 2166136261;
  const shape = [snap.questId, snap.turn, snap.playerHand, snap.boardCards,
    snap.discard, snap.conds, snap.deckCount, snap.mp, snap.usedSkills];
  for (const ch of JSON.stringify(shape)) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619) >>> 0;
  return () => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleCopy(pool, random) {
  const deck = pool.slice();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function actionKey(action) {
  if (!action) return null;
  const targetIdx = action.targetIdx ?? action.target?.idx ?? '';
  return [action.type || action.kind, action.id || '', action.key || '', targetIdx].join('|');
}

function commandActionKey(command) {
  if (!command) return null;
  return [command.kind, command.id || '', command.key || '', command.target?.idx ?? ''].join('|');
}

function availableSkills(snap) {
  return (snap.playerSkills || snap.skillIds || []).filter(id => {
    const skill = B.md.get('skills', id);
    if (!skill || skill.is_instant || skill.is_field_effect) return false;
    if ((snap.mp || 0) < (skill.cost || 0)) return false;
    if (skill.limit_count && ((snap.usedSkills || {})[id] || 0) >= skill.limit_count) return false;
    return !B.skillNeedsTarget(id) || (snap.playerHand || []).length > 0;
  });
}

function enumerateRootActions(state) {
  const actions = new Map();
  for (const move of S6.expandPlays(state)) actions.set(actionKey(move.act), move.act);
  for (const { sid, idx } of LIVE.skillCandidates(state)) {
    const result = LIVE.usePlayerSkill(state, sid, idx);
    if (result) actions.set(actionKey(result.act), result.act);
  }
  for (const idx of LIVE.feTargets(state)) {
    const result = S8.invokeFieldEffect(state, idx);
    if (result) actions.set(actionKey(result.act), result.act);
  }
  return [...actions.values()];
}

function applyRootAction(state, action) {
  if (action.type === 'play') {
    const index = state.hand.findIndex(card => CN(card) === action.key);
    return index < 0 ? null : S6.playCard(state, index);
  }
  if (action.type === 'skill') return LIVE.usePlayerSkill(state, action.id, action.targetIdx);
  if (action.type === 'fe') return S8.invokeFieldEffect(state, action.targetIdx);
  return null;
}

function hasRootDrawOpportunity(snap, pool, actions, skills) {
  if (!pool.length) return false;
  for (const action of actions) {
    const probe = AP.snapToState(snap);
    probe.skillIds = skills;
    probe.deck = pool.map(card => ({ ...card, o: { ...(card.o || {}) } }));
    let result;
    try { result = applyRootAction(probe, action); }
    catch (error) { result = null; }
    if (result && result.st && result.st.deck.length < pool.length) return true;
  }
  return false;
}

function baselineActionHasDraw(snap, command) {
  const pool = makePool(snap);
  if ((snap.deck || []).length !== 0 || pool.length !== snap.deckCount || !pool.length) return false;
  let action = null;
  if (command && command.kind === 'play') action = { type: 'play', key: command.key };
  if (command && command.kind === 'skill') action = { type: 'skill', id: command.id, targetIdx: command.target?.idx };
  if (command && command.kind === 'fe') action = { type: 'fe', id: command.id, targetIdx: command.target?.idx };
  if (!action) return false;
  const probe = AP.snapToState(snap);
  probe.skillIds = availableSkills(snap);
  probe.deck = pool.map(card => ({ ...card, o: { ...(card.o || {}) } }));
  let result;
  try { result = applyRootAction(probe, action); }
  catch (error) { result = null; }
  return !!(result && result.st && result.st.deck.length < pool.length);
}

function connectivity(hand) {
  let links = 0;
  for (let i = 0; i < hand.length; i++) {
    const a = hand[i];
    if (a.o && a.o.ember) continue;
    for (let j = 0; j < hand.length; j++) {
      if (i === j) continue;
      const b = hand[j];
      if (b.o && b.o.ember) continue;
      if (a.s === b.s || Math.abs(a.n - b.n) <= 1) links++;
    }
  }
  return links;
}

function evaluateRootResult(before, action, transition, totalObjectives) {
  if (!transition || !transition.st) return null;
  const after = transition.st;
  after._total0 = totalObjectives;
  const score = LIVE.progressScore(after, after.board.length)
    + after.hand.length * 28
    + connectivity(after.hand) * 2
    + ((after.mp || 0) - (before.mp || 0)) * 0.8
    + ((after.hp || 0) - (before.hp || 0)) * 6
    + (before.conds.length - after.conds.length) * 5000;
  return Number.isFinite(score) ? score : null;
}

function summarize(deltas) {
  const n = deltas.length;
  if (!n) return null;
  const mean = deltas.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1
    ? deltas.reduce((a, value) => a + (value - mean) ** 2, 0) / (n - 1)
    : Infinity;
  const standardError = Math.sqrt(variance / n);
  return { n, mean, standardError, lowerTwoSE: mean - 2 * standardError };
}

function choose(snap, baselineCommand, options = {}) {
  const sampleCount = Math.max(3, Math.floor(options.samples || DEFAULT_SAMPLES));
  const pool = makePool(snap);
  if ((snap.deck || []).length !== 0 || pool.length !== snap.deckCount) {
    return { action: null, reason: 'deck-model-mismatch', samples: 0, nodes: 0, transitions: 0 };
  }

  const state = AP.snapToState(snap);
  state.skillIds = availableSkills(snap);
  state._total0 = state.conds.length;
  const rootActions = enumerateRootActions(state);
  const baselineKey = commandActionKey(baselineCommand);
  if (!baselineKey || !rootActions.some(action => actionKey(action) === baselineKey)) {
    return { action: null, reason: 'baseline-action-not-in-root', samples: 0, nodes: 1, transitions: rootActions.length };
  }
  if (!hasRootDrawOpportunity(snap, pool, rootActions, state.skillIds)) {
    return { action: null, reason: 'no-root-hidden-draw', samples: 0, nodes: 1,
      transitions: rootActions.length, drawSensitive: false };
  }

  const scores = new Map(rootActions.map(action => [actionKey(action), Array(sampleCount).fill(null)]));
  const random = makeRandom(snap);
  let validSamples = 0;
  let transitions = rootActions.length;
  for (let sample = 0; sample < sampleCount; sample++) {
    const world = AP.snapToState(snap);
    world.skillIds = state.skillIds;
    world._total0 = state._total0;
    world.deck = shuffleCopy(pool, random);
    const sampleScores = new Map();
    for (const action of rootActions) {
      let result;
      try { result = applyRootAction(world, action); }
      catch (error) { result = null; }
      transitions++;
      const score = evaluateRootResult(world, action, result, state._total0);
      if (score != null) sampleScores.set(actionKey(action), score);
    }
    if (!sampleScores.has(baselineKey)) continue;
    validSamples++;
    for (const [key, score] of sampleScores) scores.get(key)[sample] = score;
  }

  const baselineScores = scores.get(baselineKey) || [];
  const alternatives = [];
  for (const action of rootActions) {
    const key = actionKey(action);
    if (key === baselineKey) continue;
    const values = scores.get(key) || [];
    const paired = [];
    for (let i = 0; i < Math.min(values.length, baselineScores.length); i++) {
      if (values[i] != null && baselineScores[i] != null) paired.push(values[i] - baselineScores[i]);
    }
    const stats = summarize(paired);
    if (stats) alternatives.push({ action, key, ...stats });
  }
  alternatives.sort((a, b) => b.lowerTwoSE - a.lowerTwoSE || b.mean - a.mean);
  const best = alternatives[0] || null;
  const accepted = best && best.lowerTwoSE > Math.max(5, Number(options.minGain || 0));
  return {
    action: accepted ? best.action : null,
    baselineKey,
    selectedKey: accepted ? best.key : baselineKey,
    reason: accepted ? 'paired-root-gain' : (best ? 'no-significant-root-gain' : 'no-alternatives'),
    drawSensitive: true,
    samples: validSamples,
    requestedSamples: sampleCount,
    nodes: sampleCount + 1,
    transitions,
    scores: alternatives.map(item => ({
      action: item.key,
      samples: item.n,
      meanGain: Number(item.mean.toFixed(2)),
      standardError: Number(item.standardError.toFixed(2)),
      lowerTwoSE: Number(item.lowerTwoSE.toFixed(2)),
    })),
  };
}

function toCommand(action, snap) {
  if (!action) return null;
  const state = AP.snapToState(snap);
  const target = action.targetIdx != null && state.hand[action.targetIdx]
    ? { n: state.hand[action.targetIdx].n, s: state.hand[action.targetIdx].s,
      sq: !!state.hand[action.targetIdx].o.square, idx: action.targetIdx }
    : null;
  if (action.type === 'play') {
    const index = state.hand.findIndex(card => CN(card) === action.key);
    if (index < 0) return null;
    const card = state.hand[index];
    return { kind: 'play', n: card.n, s: card.s, sq: !!card.o.square,
      idx: index, key: action.key, note: '905 shared-root paired scenario' };
  }
  if (action.type === 'skill') return { kind: 'skill', id: action.id, key: action.key,
    target, note: '905 shared-root paired scenario' };
  if (action.type === 'fe') return { kind: 'fe', id: action.id || state.fe?.skillId,
    key: action.key, target, note: '905 shared-root paired scenario' };
  return null;
}

module.exports = { choose, toCommand, actionKey, commandActionKey,
  baselineActionHasDraw, DEFAULT_SAMPLES };
