// V10: replace only a frozen empty-hand endTurn with a productive, legal,
// no-target draw skill. Only public counts are used, never hidden identities.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const AP = require('../autopilot_core.js');
const DRAW_SKILLS = new Set([111, 122]);

function choose(snap, fallback) {
  const unchanged = reason => ({ command: fallback, reason, evaluated: 0, candidates: [] });
  if (!snap || snap.questId !== 905 || snap.feId !== 9 || snap.phase !== 'player_select') {
    return unchanged('outside-905-player-turn');
  }
  assert.deepEqual(snap.deck, [], 'V10 must not receive hidden card identities');
  assert.ok(Number.isInteger(snap.deckCount) && snap.deckCount >= 0, 'public deckCount is required');
  if (!fallback || fallback.kind !== 'endTurn' || snap.playerHand.length !== 0 || !snap.conds.length) {
    return unchanged('not-an-empty-hand-end-turn');
  }
  if (!snap.deckCount) return unchanged('empty-deck');
  const ids = [...new Set(snap.playerSkills || snap.skillIds || [])]
    .filter(id => DRAW_SKILLS.has(id)).sort((a, b) => a - b);
  if (!ids.length) return unchanged('no-supported-draw-skill');
  const visible = AP.snapToState(snap);
  assert.deepEqual(visible.deck, []);
  const R = S6.buildState(visible);
  const facade = new B.X.SkillFacade();
  const candidates = [];
  let evaluated = 0;
  for (const id of ids) {
    // One charged expandPlays call per additional skill-legality enumeration.
    // The state is empty-handed, so no play transitions/hidden draws occur.
    S6.expandPlays(visible);
    evaluated++;
    const skill = B.md.get('skills', id);
    assert.equal(B.skillNeedsTarget(id), false);
    if (!facade.canInvoke(R.state2, R.p, id, undefined)) continue;
    const requested = id === 111 ? skill.effect_value1
      : Math.max(0, skill.effect_value2 - visible.hand.length);
    const drawn = Math.min(snap.deckCount, requested);
    if (drawn <= 0) continue;
    candidates.push({ id, drawn, cost: facade.currentCost(R.p, skill) });
  }
  candidates.sort((a, b) => b.drawn - a.drawn || a.cost - b.cost || a.id - b.id);
  const selected = candidates[0];
  if (!selected) return { command: fallback, reason: 'no-legal-productive-draw', evaluated, candidates };
  AP.resetPlan();
  return { command: { kind: 'skill', id: selected.id, key: `[${selected.id}]`,
    target: null, note: '905 empty-hand public draw boundary' },
  reason: 'productive-empty-hand-draw', selected, evaluated, candidates };
}

module.exports = { choose };
