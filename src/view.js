'use strict';

// This function is shared by the simulator and the live reader. Never serialize the
// game object, deck entries, hand identifiers, opponent hand or the random stream.
function observe(s) {
  const card = c => {
    if (!c.revealed) throw Error('当前牌面还没有翻开。');
    return {n:c.n, s:c.suits[0] || 'u', sq:!!c.options?.square,
      cu:!!c.options?.curse, em:!!c.options?.ember, pu:!!c.options?.purify, mana:c.manaValue || 0};
  };
  const buffs = member => {
    const out = {};
    for (const b of member.buffState.buffs) {
      const key = b.master.key;
      out[key] = (out[key] || 0) + (b.effectValue ?? (b.value || 1));
    }
    return out;
  };
  const hp = s.player.breakConditions[0];
  const fe = s.fieldEffect, feId = s.quest.field_effect_id;
  const fields = {4:['activeNumberMap'],6:['mod','current','deltaOnComplete'],
    8:['countLimit','defaultCountLimit'],81:['countLimit','defaultCountLimit'],
    9:['stance','stanceLimit','stanceLimitDelta','defaultStanceLimit'],
    51:['player','enemy','pot','action'],90:['mana','manaDrawCount'],
    91:['elementsMap','fullElementAtSliceIndex']};
  const feInternal = {};
  for (const key of fields[feId] || []) {
    const v = fe?.internalState?.[key];
    if (v !== undefined) feInternal[key] = v && typeof v === 'object' ? {...v} : v;
  }
  return {
    questId:s.questId, phase:s.phase, turn:s.turn, sendCount:s.sendCardCountThisTurn || 0,
    playerHand:s.player.hand.cards.map(card), boardCards:s.board.cards.map(card),
    deckCount:s.deck.cards.length, playerSkills:[...s.playerSkills], usedSkills:{...s.player.usedSkillCountMap},
    playerBuffs:buffs(s.player), enemyBuffs:buffs(s.enemy),
    conds:s.enemy.breakConditions.map(c=>({type:c.type,param1:c.param1,max:c.maxCount,remain:c.remainCount})),
    mp:s.player.specialPoint, enemyAtk:s.enemy.currentAtk, hpRemain:hp?.remainCount, hpMax:hp?.maxCount,
    feId, feInternal, feSkillId:fe?.skillId ?? null, feUsed:fe?.usedCount || 0,
    blocked:!!(s.isInAnimation || s.isInputLocked || s.uiState?.selectSkillTarget),
    gameResult:s.isGameEnd() ? (s.isWin() ? 'WIN':'LOSE') : null,
  };
}

// Resolve a hand position only at dispatch, after checking the observation again.
function dispatch(state, controller, command, expected, read) {
  if (controller.state !== state || expected.gameResult || expected.blocked ||
      JSON.stringify(read(state)) !== JSON.stringify(expected)) throw Error('对局状态已变化，未执行动作。');
  if (expected.phase === 'preflop' && command.kind === 'call') return controller.operate('decidePokerAction','call');
  if (expected.phase !== 'player_select') throw Error('当前阶段不能出牌。');
  const resolve = t => {
    const c = state.player.hand.cards[t.idx];
    if (!c || c.n !== t.n || (c.suits[0] || 'u') !== t.s || !!c.options?.square !== !!t.sq) {
      throw Error('手牌位置已改变。');
    }
    return c.id;
  };
  if (command.kind === 'play') return controller.operate('selectCardByCardId',resolve(command));
  if (command.kind === 'endTurn') return controller.operate('forceTurnEnd');
  const target = command.target ? resolve(command.target) : undefined;
  if (command.kind === 'skill' && expected.playerSkills.includes(command.id)) {
    return controller.operate('invokeSkill',command.id,target);
  }
  if (command.kind === 'fe' && command.id === expected.feSkillId) {
    return controller.operate('invokeFieldEffect',command.id,target);
  }
  throw Error('不支持的指令。');
}
module.exports = {observe,dispatch};
