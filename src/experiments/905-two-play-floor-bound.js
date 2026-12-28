// V24: use the exact post-draw end-turn utility as a cheap incumbent floor.
// Only reject challengers whose admissible two-play upper bound cannot clear
// that floor; any unresolved challenger keeps the frozen V11 action.
const assert = require('node:assert/strict');
const MODEL = require('./905-survival-aware.js');
const STALLED = require('./905-stalled-hand-draw.js');
const COUNTS = require('./905-draw-efficiency.js');
const TWO_PLAY = require('./905-two-play-progress.js');
const BOUND = require('./905-two-play-bound.js');

function choose(snap, fallback, opts = {}) {
  let evaluated = 0;
  let boundPruned = 0;
  const preserve = (direct, reason, extra = {}) => ({ ...direct, ...extra, reason,
    evaluated, boundPruned });
  if (!snap || snap.questId !== 905 || snap.feId !== 9 || snap.phase !== 'player_select'
    || fallback?.kind !== 'endTurn' || !snap.conds.length) {
    return { command: fallback, reason: 'outside-two-play-floor-bound-root',
      evaluated, boundPruned, candidates: [] };
  }
  assert.deepEqual(snap.deck, [], 'V24 must not receive hidden card identities');
  const direct = STALLED.choose(snap, fallback, {
    precheckedNoLegalPlay: !!opts.precheckedNoLegalPlay,
  });
  evaluated += direct.evaluated;
  if (!direct.selected || !direct.candidates.length) return { ...direct, evaluated };
  const histogram = COUNTS.publicCounts(snap);
  if (!histogram || !snap.deckCount) return preserve(direct, 'unreconciled-public-belief-keeps-v11');
  const root = MODEL.visibleState(snap);
  const totalObjectives = root.conds.length;
  const floorOutcome = MODEL.endTurnOutcome(root, totalObjectives);
  const floorUnits = TWO_PLAY.utilityUnits(floorOutcome);
  const work = [];
  for (const action of direct.candidates) {
    const transition = MODEL.transition(root, { type: 'skill', id: action.id,
      targetIdx: action.targetIdx, key: `[${action.id}]` });
    if (!transition || transition.pending !== action.drawn
      || transition.pending > histogram.reduce((sum, card) => sum + card.count, 0)) continue;
    const afterOutcome = MODEL.endTurnOutcome(transition.st, totalObjectives);
    if (TWO_PLAY.utilityUnits(afterOutcome) !== floorUnits) {
      return preserve(direct, 'draw-action-changes-end-turn-floor', {
        floorUnits, changedAction: action,
      });
    }
    work.push({
      action,
      transition,
      denominator: TWO_PLAY.MODEL_COMBINATORIAL(root.deckCount, transition.pending),
    });
  }
  const incumbent = work.find(item => item.action.id === direct.selected.id
    && item.action.targetIdx === direct.selected.targetIdx);
  if (!incumbent) return preserve(direct, 'missing-frozen-v11-action', { floorUnits });
  const reserve = Number.isFinite(opts.reserveBudget) ? Math.max(0, opts.reserveBudget) : 400;
  const remaining = Number.isFinite(opts.remainingBudget)
    ? Math.max(0, opts.remainingBudget - direct.evaluated) : Infinity;
  const boundChecks = work.filter(item => item !== incumbent).length * histogram.length;
  if (remaining < boundChecks + reserve) {
    return preserve(direct, 'floor-bound-does-not-fit-budget', {
      floorUnits, remainingChecks: remaining, requiredChecks: boundChecks,
      reservedBaselineChecks: reserve,
    });
  }
  const unresolved = [];
  const candidates = [{ ...incumbent.action, floorUnits, pruned: false }];
  for (const item of work) {
    if (item === incumbent) continue;
    const boundItem = {
      transition: item.transition,
      denominator: item.denominator,
      boundExpansions: 0,
    };
    const upper = BOUND.drawUpperBound(root, boundItem, histogram, totalObjectives);
    evaluated += boundItem.boundExpansions;
    const floor = {
      numerator: BigInt(floorUnits) * item.denominator,
      denominator: item.denominator,
    };
    const comparison = BOUND.compareRatio(upper, floor);
    const row = { ...item.action, floorUnits,
      upperBoundNumerator: upper.numerator.toString(),
      upperBoundDenominator: upper.denominator.toString(),
      legalCopies: upper.legalCopies, pruned: comparison <= 0 };
    candidates.push(row);
    if (comparison <= 0) boundPruned++;
    else unresolved.push(item);
  }
  if (!unresolved.length) {
    return preserve(direct, 'challengers-bounded-by-end-turn-floor', {
      floorUnits, floorValue: floorOutcome.value, candidates,
    });
  }
  return preserve(direct, 'unresolved-upper-bound-keeps-v11', {
    floorUnits, floorValue: floorOutcome.value, candidates,
  });
}

module.exports = { choose };
