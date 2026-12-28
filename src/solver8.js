// solver8.js — 场景技能（Field Effect 主动技能）支持
//
// 源码依据：
//   judge.js:44332-44389  class FieldEffect  —— skillId / usedCount / maxActivateCount / refresh
//   judge.js:45190-45215  selectCardByCardId / invokeFieldEffect（UI 侧，用于传目标牌）
//   judge.js:44493        PhaseTurnStart 里 fieldEffect.refresh() 重置每回合次数
//   技能效果 switchFieldEffectSkillId 会改写 state2.fieldEffect.skillId（304/305/307 互切）
const B = require('./solver6_base.js');
const S6 = require('./solver6.js');
const { X, md, CN, OPT, mkReal, conv, makeFE, feRestActivate, skillNeedsTarget } = B;

// 调用场景技能。
//   st         : 求解器状态
//   targetIdx  : 需要选目标牌时的手牌下标（null 表示无目标）
//
// 与旧版的区别：
//   1) 支持传目标牌（301 分割 / 304 计数上升 / 305 计数下降 / 306 弃疗 / 310 翻转 必需）
//   2) 受每回合次数限制（active_skill_count_per_turn）
//   3) 支持 skillId 运行时切换（写回 fe.skillId 与 usedCount）
function invokeFieldEffect(st, targetIdx) {
  const q = md.get('quests', st.questId) || {};
  const feMaster = md.get('field_effects', st.feId) || {};
  const fe = st.fe || makeFE(st.feId, q.params);
  if (!fe) return null;

  const skillId = fe.skillId ?? feMaster.active_skill_id;
  if (skillId == null) return null;

  // 本回合次数上限（源码 restActivateCount，引擎里只在 UI 层拦，这里补进模型）
  if (feRestActivate(fe, st.playerBuffs) <= 0) return null;

  const skill = md.get('skills', skillId);
  if (!skill) return null;
  // 需要目标的技能：没给目标就不用
  if (skillNeedsTarget(skillId) && (targetIdx == null || !st.hand[targetIdx])) return null;

  const p = new X.Member(true), e = new X.Member(false);
  p.specialPoint = st.mp;
  p.skillIds = st.skillIds || [];
  p.usedSkillCountMap = { ...(st.used || {}) };
  p.hand.cards = st.hand.map(mkReal);
  if (st.hp != null) {
    const life = new X.BreakCondition('player_life', st.hpMax || st.hp, null, false, null);
    life.remainCount = Math.max(0, Math.min(st.hp, st.hpMax || st.hp));
    p.breakConditions = [life];
  }
  e.currentAtk = st.enemyAtk;
  e.originalAtk = q.atk || 0;
  const board = new X.Field(); board.cards = st.board.map(mkReal);
  const deck = new X.Field(); deck.cards = st.deck.map(mkReal);
  const discard = new X.Field(); discard.cards = st.discard.map(mkReal);

  const state2 = {
    player: p, enemy: e, board, deck, discard, phase: 'player_select',
    fieldEffect: {
      master: feMaster,
      internalState: JSON.parse(JSON.stringify(fe.internalState || {})),
      module: fe.module,
      skillId,                         // switchFieldEffectSkillId 会改写它
      usedCount: fe.usedCount || 0,
    },
    quest: q, sendCardCountThisTurn: st.sendCount || 0,
    achievement: { judge: () => {} },
    thisTurnResult: () => ({ add: () => {}, update: () => {} }),
    updateScript: () => {}, soundManager: { register: () => {} },
    checkGameEndScript: () => {}, isGameEnd: () => false,
  };

  const sf = new X.SkillFacade();
  const tgt = (targetIdx != null && targetIdx >= 0) ? p.hand.cards[targetIdx] : null;
  const tgtId = tgt ? tgt.id : undefined;

  let ok = false;
  try { ok = sf.canInvoke(state2, p, skillId, tgtId, false); } catch (err) { return null; }
  if (!ok) return null;

  const beforeHand = p.hand.cards.map(c => c.n + (c.suits || []).join('') + JSON.stringify(OPT(c))).sort().join(',');
  const beforeMp = p.specialPoint;
  const beforeDeck = deck.cards.length;
  const beforeSkill = state2.fieldEffect.skillId;

  try { sf.invoke(state2, p, skillId, tgtId, false); } catch (err) { return null; }

  const afterHand = p.hand.cards.map(c => c.n + (c.suits || []).join('') + JSON.stringify(OPT(c))).sort().join(',');
  const changed = afterHand !== beforeHand
    || p.specialPoint !== beforeMp
    || deck.cards.length !== beforeDeck
    || state2.fieldEffect.skillId !== beforeSkill;
  if (!changed) return null;

  const pb = B.buffSnap(p.buffState), eb = B.buffSnap(e.buffState);
  return {
    st: {
      ...st,
      hand: p.hand.cards.map(conv),
      board: board.cards.map(conv),
      deck: deck.cards.map(conv),
      discard: discard.cards.map(conv),
      mp: p.specialPoint,
      used: { ...p.usedSkillCountMap },
      hp: p.breakConditions[0] ? p.breakConditions[0].remainCount : st.hp,
      playerBuffs: pb.map, playerBuffRest: pb.rest,
      enemyBuffs: eb.map, enemyBuffRest: eb.rest,
      fe: {
        ...fe,
        internalState: state2.fieldEffect.internalState,
        // 切换后的场景技能 id（304->305 / 305->304 / 307->304）
        skillId: state2.fieldEffect.skillId,
        usedCount: (fe.usedCount || 0) + 1,
      },
    },
    act: {
      type: 'fe', id: skillId, targetIdx: targetIdx ?? null,
      name: skill['name-zh-cn'] || skill.name,
    },
  };
}

// 回合开始时重置场景技能次数（源码 FieldEffect.refresh）
function resetFeTurn(st) {
  if (!st.fe) return st;
  return { ...st, fe: { ...st.fe, usedCount: 0 } };
}

module.exports = {
  X, md, CN, invokeFieldEffect, resetFeTurn,
  playCard: S6.playCard, expandPlays: S6.expandPlays,
  searchTurn: S6.searchTurn, buildState: S6.buildState,
};
