// V18: only spend the last legal Restoration window when it draws at least
// two real cards. V13 showed that one card costs 10MP and a board action.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const AP = require('../autopilot_core.js');
const STALLED = require('./905-stalled-hand-draw.js');

function choose(snap, fallback) {
  if (!snap || snap.questId !== 905 || snap.feId !== 9 || snap.phase !== 'player_select'
    || fallback?.kind !== 'play' || !snap.conds.length
    || !(snap.playerSkills || snap.skillIds || []).includes(122)) return STALLED.choose(snap, fallback);
  assert.deepEqual(snap.deck, [], 'V13 must not receive hidden card identities');
  assert.ok(Number.isInteger(snap.deckCount) && snap.deckCount >= 0, 'public deckCount is required');
  const skill = B.md.get('skills', 122);
  assert.equal(skill.effect_key1, 'limitUnderCombo');
  assert.equal(skill.effect_key2, 'drawUntil');
  const requested = Math.max(0, skill.effect_value2 - snap.playerHand.length);
  if (Math.min(snap.deckCount,requested) < 2 || snap.boardCards.length !== skill.effect_value1) {
    return { command: fallback, reason: 'outside-productive-deadline', evaluated: 0, candidates: [] };
  }
  const visible = AP.snapToState(snap);
  // One charged expansion covers the root check, plus one per legality check.
  const plays = S6.expandPlays(visible);
  const unchanged = reason => ({ command: fallback, reason, evaluated: 1, candidates: [] });
  const idx = fallback.idx ?? AP.findIdx(visible, fallback.key);
  const card = visible.hand[idx];
  if (!card || card.n !== fallback.n || (fallback.s && card.s !== fallback.s)
    || !plays.some(move => move.act.key === B.CN(card))) return unchanged('frozen-play-not-legal');
  const R = S6.buildState(visible);
  if (R.board.currentComboCount() !== skill.effect_value1) return unchanged('outside-real-combo-deadline');
  S6.expandPlays(visible);
  const facade = new B.X.SkillFacade();
  if (!facade.canInvoke(R.state2, R.p, 122)) return { ...unchanged('restoration-not-legal'), evaluated: 2 };
  const selected = { id: 122, targetIdx: null, drawn: Math.min(snap.deckCount, requested),
    netGain: Math.min(snap.deckCount, requested), cost: facade.currentCost(R.p, skill) };
  AP.resetPlan();
  return { command: { kind: 'skill', id: 122, key: '[122]', target: null,
    note: '905 Restoration minimum two-card yield' },
  reason: 'restoration-two-card-yield', evaluated: 2, selected, candidates: [selected] };
}

module.exports = { choose };
