// V23: use a one-play lower bound for the incumbent and an admissible
// two-play progress upper bound to reject challengers before deep enumeration.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const MODEL = require('./905-survival-aware.js');
const STALLED = require('./905-stalled-hand-draw.js');
const COUNTS = require('./905-draw-efficiency.js');
const DRAW = require('./905-draw-boundary.js');
const TWO_PLAY = require('./905-two-play-progress.js');

function drawUpperBound(root, item, histogram, totalObjectives) {
  let legalCopies = 0;
  for (const entry of histogram) {
    const card = { n: entry.n, s: entry.s, o: {}, mana: 0 };
    const branch = { ...item.transition.st, deck: [],
      hand: item.transition.st.hand.concat([card]) };
    const moves = S6.expandPlays(branch);
    item.boundExpansions++;
    const key = `${entry.n}${entry.s}`;
    const legal = moves.some(move => move.act.key === key);
    if (legal) legalCopies += entry.count;
  }
  const denominator = item.denominator;
  const atLeastOneLegal = denominator
    - TWO_PLAY.MODEL_COMBINATORIAL(root.deckCount - legalCopies, item.transition.pending);
  const completed = totalObjectives - item.transition.st.conds.length;
  const combo = item.transition.st.board.length % 20;
  const availablePlays = Math.min(2, item.transition.st.hand.length + item.transition.pending);
  const numerator = BigInt(completed * 20 + combo) * denominator
    + BigInt(availablePlays) * atLeastOneLegal;
  const capped = numerator > BigInt(totalObjectives * 20) * denominator
    ? BigInt(totalObjectives * 20) * denominator : numerator;
  return { numerator: capped, denominator, legalCopies, atLeastOneLegal,
    availablePlays };
}

function onePlayLowerBound(root, item, histogram, totalObjectives) {
  const outcomes = TWO_PLAY.chooseCounts(histogram, item.transition.pending);
  assert.equal(outcomes.length, item.outcomeCount);
  const records = [];
  let numerator = 0n;
  const reduceAtk = B.md.get('quests', 905).reduce_atk_per_combo;
  let expansions = 0;
  for (const outcome of outcomes) {
    const hand = item.transition.st.hand.concat(outcome.picks.flatMap((count, index) =>
      Array.from({ length: count }, () => ({ n: histogram[index].n, s: histogram[index].s, o: {}, mana: 0 }))));
    const state = { ...item.transition.st, deck: [], hand };
    const first = S6.expandPlays(state);
    expansions++;
    let value = TWO_PLAY.utilityUnits(MODEL.endTurnOutcome(state, totalObjectives));
    const eligible = [];
    for (const play of first) {
      if (DRAW.knownPlayDrawCount(state, play.act) > 0) continue;
      const after = { ...play.st, enemyAtk: play.st.enemyAtk - reduceAtk };
      const result = MODEL.endTurnOutcome(after, totalObjectives);
      value = Math.max(value, TWO_PLAY.utilityUnits(result));
      if (!result.won && after.conds.length > 0) eligible.push(after);
    }
    numerator += outcome.weight * BigInt(value);
    records.push({ outcome, state, first, value, eligible });
  }
  return { numerator, denominator: item.denominator, records, expansions };
}

function finishTwoPlayLowerBound(root, bound, totalObjectives) {
  let numerator = 0n;
  let expansions = 0;
  for (const record of bound.records) {
    let value = record.value;
    for (const after of record.eligible) {
      const second = S6.expandPlays(after);
      expansions++;
      for (const play of second) {
        if (DRAW.knownPlayDrawCount(after, play.act) > 0) continue;
        const next = { ...play.st, enemyAtk: play.st.enemyAtk - B.md.get('quests', 905).reduce_atk_per_combo };
        value = Math.max(value, TWO_PLAY.utilityUnits(MODEL.endTurnOutcome(next, totalObjectives)));
      }
    }
    numerator += record.outcome.weight * BigInt(value);
  }
  return { numerator, denominator: bound.denominator, expansions };
}

function scoreChallenger(root, item, histogram, totalObjectives) {
  const outcomes = TWO_PLAY.chooseCounts(histogram, item.transition.pending);
  assert.equal(outcomes.length, item.outcomeCount);
  const reduceAtk = B.md.get('quests', 905).reduce_atk_per_combo;
  let numerator = 0n;
  let expansions = 0;
  for (const outcome of outcomes) {
    const hand = item.transition.st.hand.concat(outcome.picks.flatMap((count, index) =>
      Array.from({ length: count }, () => ({ n: histogram[index].n, s: histogram[index].s, o: {}, mana: 0 }))));
    const state = { ...item.transition.st, deck: [], hand };
    const first = S6.expandPlays(state);
    expansions++;
    let value = TWO_PLAY.utilityUnits(MODEL.endTurnOutcome(state, totalObjectives));
    for (const play1 of first) {
      if (DRAW.knownPlayDrawCount(state, play1.act) > 0) continue;
      const after1 = { ...play1.st, enemyAtk: play1.st.enemyAtk - reduceAtk };
      const result1 = MODEL.endTurnOutcome(after1, totalObjectives);
      value = Math.max(value, TWO_PLAY.utilityUnits(result1));
      if (result1.won || after1.conds.length === 0) continue;
      const second = S6.expandPlays(after1);
      expansions++;
      for (const play2 of second) {
        if (DRAW.knownPlayDrawCount(after1, play2.act) > 0) continue;
        const after2 = { ...play2.st, enemyAtk: play2.st.enemyAtk - reduceAtk };
        value = Math.max(value, TWO_PLAY.utilityUnits(MODEL.endTurnOutcome(after2, totalObjectives)));
      }
    }
    numerator += outcome.weight * BigInt(value);
  }
  return { numerator, denominator: item.denominator, expansions };
}

function compareRatio(a, b) {
  const left = a.numerator * b.denominator;
  const right = b.numerator * a.denominator;
  return left > right ? 1 : left < right ? -1 : 0;
}

function normalizedValue(score, totalObjectives) {
  return Number(score.numerator) / Number(score.denominator) / (totalObjectives * 20);
}

function countOutcomes(histogram, drawn) {
  let count = 0;
  function visit(index, left) {
    if (index === histogram.length) { if (left === 0) count++; return; }
    for (let take = 0; take <= Math.min(histogram[index].count, left); take++) {
      visit(index + 1, left - take);
    }
  }
  visit(0, drawn);
  return count;
}

function choose(snap, fallback, opts = {}) {
  let evaluated = 0;
  let boundPruned = 0;
  let lowerBoundExpansions = 0;
  let exactCandidateExpansions = 0;
  const preserve = (direct, reason, extra = {}) => ({ ...direct, ...extra, reason, evaluated,
    boundPruned, lowerBoundExpansions, exactCandidateExpansions });
  if (!snap || snap.questId !== 905 || snap.feId !== 9 || snap.phase !== 'player_select'
    || fallback?.kind !== 'endTurn' || !snap.conds.length) {
    return { command: fallback, reason: 'outside-two-play-bound-root', evaluated,
      boundPruned, lowerBoundExpansions, exactCandidateExpansions, candidates: [] };
  }
  assert.deepEqual(snap.deck, [], 'V23 must not receive hidden card identities');
  const direct = STALLED.choose(snap, fallback, { precheckedNoLegalPlay: !!opts.precheckedNoLegalPlay });
  evaluated += direct.evaluated;
  if (!direct.selected || !direct.candidates.length) return { ...direct, evaluated };
  const histogram = COUNTS.publicCounts(snap);
  if (!histogram || !snap.deckCount) return preserve(direct, 'unreconciled-public-belief-keeps-v11');
  const root = MODEL.visibleState(snap);
  const totalObjectives = root.conds.length;
  const remaining = Number.isFinite(opts.remainingBudget)
    ? Math.max(0, opts.remainingBudget - direct.evaluated) : Infinity;
  const reserve = Number.isFinite(opts.reserveBudget) ? Math.max(0, opts.reserveBudget) : 400;
  const work = [];
  for (const action of direct.candidates) {
    const transition = MODEL.transition(root, { type: 'skill', id: action.id,
      targetIdx: action.targetIdx, key: `[${action.id}]` });
    if (!transition || transition.pending !== action.drawn
      || transition.pending > histogram.reduce((sum, card) => sum + card.count, 0)) continue;
    const outcomeCount = countOutcomes(histogram, transition.pending);
    work.push({ action, transition, outcomeCount, boundExpansions: 0,
      denominator: TWO_PLAY.MODEL_COMBINATORIAL(root.deckCount, transition.pending),
      maxPlays: Math.min(2, transition.st.hand.length + transition.pending) });
  }
  const incumbent = work.find(item => item.action.id === direct.selected.id
    && item.action.targetIdx === direct.selected.targetIdx);
  if (!incumbent) return preserve(direct, 'missing-frozen-v11-action');
  const challengerChecks = work.filter(item => item !== incumbent).length * histogram.length;
  const lowerBoundRequired = incumbent.outcomeCount + challengerChecks;
  if (remaining < lowerBoundRequired + reserve) {
    return preserve(direct, 'one-play-lower-bound-does-not-fit-budget', {
      remainingChecks: remaining, requiredLowerBoundChecks: lowerBoundRequired,
      reservedBaselineChecks: reserve });
  }

  const lower = onePlayLowerBound(root, incumbent, histogram, totalObjectives);
  evaluated += lower.expansions;
  lowerBoundExpansions += lower.expansions;
  const unresolved = [];
  const candidates = [{ ...incumbent.action, lowerBoundNumerator: lower.numerator.toString(),
    denominator: lower.denominator.toString(), upperBoundNumerator: null, pruned: false }];
  for (const item of work) {
    if (item === incumbent) continue;
    const upper = drawUpperBound(root, item, histogram, totalObjectives);
    evaluated += item.boundExpansions;
    if (compareRatio(upper, lower) <= 0) {
      boundPruned++;
      candidates.push({ ...item.action, upperBoundNumerator: upper.numerator.toString(),
        upperBoundDenominator: upper.denominator.toString(), legalCopies: upper.legalCopies, pruned: true });
    } else {
      unresolved.push(item);
      candidates.push({ ...item.action, upperBoundNumerator: upper.numerator.toString(),
        upperBoundDenominator: upper.denominator.toString(), legalCopies: upper.legalCopies, pruned: false });
    }
  }
  if (!unresolved.length) return preserve(direct, 'challengers-bounded-below-v11-lower-bound', {
      incumbentOnePlayLowerBound: normalizedValue(lower, totalObjectives), candidates });

  const incumbentSecondChecks = lower.records.reduce((sum, record) => sum + record.eligible.length, 0);
  const challengerWorstChecks = unresolved.reduce((sum, item) =>
    sum + item.outcomeCount * (1 + item.maxPlays), 0);
  const remainingAfterLower = Number.isFinite(opts.remainingBudget)
    ? Math.max(0, opts.remainingBudget - evaluated) : Infinity;
  const required = incumbentSecondChecks + challengerWorstChecks;
  if (remainingAfterLower < required + reserve) {
    return preserve(direct, 'unresolved-challenger-trees-do-not-fit-budget', {
      incumbentOnePlayLowerBound: normalizedValue(lower, totalObjectives),
      requiredChecks: required, remainingChecks: remainingAfterLower,
      reservedBaselineChecks: reserve, candidates });
  }

  const exactIncumbent = finishTwoPlayLowerBound(root, lower, totalObjectives);
  evaluated += exactIncumbent.expansions;
  exactCandidateExpansions += exactIncumbent.expansions;
  const scored = [{ item: incumbent, score: exactIncumbent }];
  for (const item of unresolved) {
    const score = scoreChallenger(root, item, histogram, totalObjectives);
    evaluated += score.expansions;
    exactCandidateExpansions += score.expansions;
    scored.push({ item, score });
  }
  scored.sort((a, b) => -compareRatio(a.score, b.score)
    || direct.candidates.findIndex(c => c.id === a.item.action.id && c.targetIdx === a.item.action.targetIdx)
      - direct.candidates.findIndex(c => c.id === b.item.action.id && c.targetIdx === b.item.action.targetIdx));
  const best = scored[0];
  const old = scored.find(record => record.item === incumbent);
  const scoredCandidates = scored.map(({ item, score }) => ({ ...item.action,
    numerator: score.numerator.toString(), denominator: score.denominator.toString(),
    expectedValue: normalizedValue(score, totalObjectives), exact: true }));
  if (!best || best.item === incumbent || compareRatio(best.score, old.score) <= 0) {
    return preserve(direct, 'exact-two-play-value-does-not-beat-v11', {
      incumbentOnePlayLowerBound: normalizedValue(lower, totalObjectives),
      candidates: candidates.concat(scoredCandidates) });
  }
  const action = best.item.action;
  const card = action.targetIdx == null ? null : snap.playerHand[action.targetIdx];
  return { command: { kind: 'skill', id: action.id, key: `[${action.id}]`,
    target: card ? { n: card.n, s: card.s, sq: !!card.sq, idx: action.targetIdx } : null,
    note: '905 bounded exact two-play survival-progress expectation' },
  reason: 'proven-bounded-two-play-progress-gain', evaluated, boundPruned,
  lowerBoundExpansions, exactCandidateExpansions,
  selected: { ...action, expectedValue: normalizedValue(best.score, totalObjectives) },
  incumbent: { ...incumbent.action, expectedValue: normalizedValue(old.score, totalObjectives) },
  incumbentOnePlayLowerBound: normalizedValue(lower, totalObjectives),
  candidates: candidates.concat(scoredCandidates) };
}

module.exports = { choose, drawUpperBound, compareRatio, countOutcomes, normalizedValue };
