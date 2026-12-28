// V25: replace V11 only when one challenger's exact one-play lower bound
// strictly exceeds the incumbent's admissible two-play upper bound.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const MODEL = require('./905-survival-aware.js');
const STALLED = require('./905-stalled-hand-draw.js');
const COUNTS = require('./905-draw-efficiency.js');
const TWO_PLAY = require('./905-two-play-progress.js');
const BOUND = require('./905-two-play-bound.js');
const DRAW = require('./905-draw-boundary.js');
const ROOT_LIMIT = 96;

function onePlayLowerBound(item, histogram, totalObjectives) {
  const outcomes = TWO_PLAY.chooseCounts(histogram, item.transition.pending);
  let numerator = 0n;
  const reduceAtk = B.md.get('quests', 905).reduce_atk_per_combo;
  for (const outcome of outcomes) {
    const hand = item.transition.st.hand.concat(outcome.picks.flatMap((count, index) =>
      Array.from({ length: count }, () => ({ n: histogram[index].n,
        s: histogram[index].s, o: {}, mana: 0 }))));
    const state = { ...item.transition.st, deck: [], hand };
    const moves = S6.expandPlays(state);
    item.expansions++;
    let value = TWO_PLAY.utilityUnits(MODEL.endTurnOutcome(state, totalObjectives));
    for (const play of moves) {
      if (DRAW.knownPlayDrawCount(state, play.act) > 0) continue;
      const after = { ...play.st, enemyAtk: play.st.enemyAtk - reduceAtk };
      value = Math.max(value, TWO_PLAY.utilityUnits(MODEL.endTurnOutcome(after, totalObjectives)));
    }
    numerator += outcome.weight * BigInt(value);
  }
  return { numerator, denominator: item.denominator, outcomes: outcomes.length };
}

function choose(snap, fallback, opts = {}) {
  let evaluated = 0;
  let boundPruned = 0;
  const preserve = (direct, reason, extra = {}) => ({ ...direct, ...extra,
    v11Selected: direct.selected || null, reason, evaluated, boundPruned });
  if (!snap || snap.questId !== 905 || snap.feId !== 9 || snap.phase !== 'player_select'
    || fallback?.kind !== 'endTurn' || !snap.conds.length) {
    return { command: fallback, reason: 'outside-draw-dominance-root',
      evaluated, boundPruned, candidates: [] };
  }
  assert.deepEqual(snap.deck, [], 'V25 must not receive hidden card identities');
  const direct = STALLED.choose(snap, fallback, {
    precheckedNoLegalPlay: !!opts.precheckedNoLegalPlay,
  });
  evaluated += direct.evaluated;
  if (!direct.selected || direct.candidates.length < 2) return { ...direct, evaluated };
  const histogram = COUNTS.publicCounts(snap);
  if (!histogram || !snap.deckCount) return preserve(direct, 'unreconciled-public-belief-keeps-v11');
  const root = MODEL.visibleState(snap);
  const totalObjectives = root.conds.length;
  const candidates = direct.candidates;
  const incumbentAction = direct.selected;
  const challengerAction = candidates.find(item => item.id !== incumbentAction.id
    || item.targetIdx !== incumbentAction.targetIdx);
  if (!challengerAction) return preserve(direct, 'no-distinct-challenger');
  const transition = action => MODEL.transition(root, { type: 'skill', id: action.id,
    targetIdx: action.targetIdx, key: `[${action.id}]` });
  const incumbentTransition = transition(incumbentAction);
  const challengerTransition = transition(challengerAction);
  if (!incumbentTransition || !challengerTransition
    || incumbentTransition.pending !== incumbentAction.drawn
    || challengerTransition.pending !== challengerAction.drawn) {
    return preserve(direct, 'transition-mismatch-keeps-v11');
  }
  const makeItem = (action, result) => ({
    action, transition: result,
    denominator: TWO_PLAY.MODEL_COMBINATORIAL(root.deckCount, result.pending),
    expansions: 0,
  });
  const incumbent = makeItem(incumbentAction, incumbentTransition);
  const challenger = makeItem(challengerAction, challengerTransition);
  const outcomeCount = TWO_PLAY.chooseCounts(histogram, challenger.transition.pending).length;
  const required = histogram.length * 2 + outcomeCount;
  const remaining = Number.isFinite(opts.remainingBudget)
    ? Math.max(0, opts.remainingBudget - direct.evaluated) : Infinity;
  const reserve = Number.isFinite(opts.reserveBudget) ? Math.max(0, opts.reserveBudget) : 400;
  if (required > ROOT_LIMIT || remaining < required + reserve) {
    return preserve(direct, 'dominance-refinement-does-not-fit-budget', {
      requiredChecks: required, remainingChecks: remaining,
      reservedBaselineChecks: reserve, rootLimit: ROOT_LIMIT,
    });
  }
  const incumbentBoundItem = {
    transition: incumbent.transition, denominator: incumbent.denominator,
    boundExpansions: 0,
  };
  const incumbentUpper = BOUND.drawUpperBound(root, incumbentBoundItem,
    histogram, totalObjectives);
  evaluated += incumbentBoundItem.boundExpansions;
  const lower = onePlayLowerBound(challenger, histogram, totalObjectives);
  evaluated += challenger.expansions;
  const upperComparison = BOUND.compareRatio(lower, incumbentUpper);
  const boundProof = {
    rootLimit: ROOT_LIMIT,
    requiredChecks: required,
    incumbentUpperNumerator: incumbentUpper.numerator.toString(),
    incumbentUpperDenominator: incumbentUpper.denominator.toString(),
    challengerLowerNumerator: lower.numerator.toString(),
    challengerLowerDenominator: lower.denominator.toString(),
    challengerOutcomes: lower.outcomes,
    strictDominance: upperComparison > 0,
  };
  const candidatesWithBounds = [
    { ...incumbentAction, lowerBoundNumerator: null,
      upperBoundNumerator: incumbentUpper.numerator.toString(),
      upperBoundDenominator: incumbentUpper.denominator.toString() },
    { ...challengerAction,
      lowerBoundNumerator: lower.numerator.toString(),
      lowerBoundDenominator: lower.denominator.toString(),
      outcomeCount: lower.outcomes },
  ];
  if (upperComparison <= 0) {
    return preserve(direct, 'intervals-overlap-keeps-v11', {
      incumbentUpper: incumbentUpper,
      challengerLower: lower,
      boundProof,
      candidates: candidatesWithBounds,
    });
  }
  const card = challengerAction.targetIdx == null
    ? null : snap.playerHand[challengerAction.targetIdx];
  return {
    command: { kind: 'skill', id: challengerAction.id, key: `[${challengerAction.id}]`,
      target: card ? { n: card.n, s: card.s, sq: !!card.sq,
        idx: challengerAction.targetIdx } : null,
      note: '905 one-play lower bound strictly beats V11 two-play upper bound' },
    reason: 'proven-one-play-over-two-play-dominance',
    evaluated, boundPruned, selected: challengerAction, incumbent: incumbentAction,
    incumbentUpper, challengerLower: lower, boundProof,
    candidates: candidatesWithBounds,
  };
}

module.exports = { choose, onePlayLowerBound, ROOT_LIMIT };
