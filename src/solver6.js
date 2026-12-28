// solver6.js — 通用求解器（FE 顺序修正版）
const B = require('./solver6_base.js');
const { X, md, CN, OPT, mkReal, conv, makeFE } = B;

function buildState(st) {
  const q = md.get('quests', st.questId) || {};
  const feMaster = md.get('field_effects', st.feId) || md.get('field_effects', 99);
  const p = new X.Member(true), e = new X.Member(false);
  p.specialPoint = st.mp;
  p.skillIds = st.skillIds || [];
  p.usedSkillCountMap = { ...(st.used || {}) };
  p.hand.cards = st.hand.map(mkReal);

  // 【关键】恢复玩家 HP：源码里玩家生命就是一个 breakCondition
  //   _fetchPlayerBreakConditions(life) => [new BreakCondition("player_life", life)]
  //   heal() / addHp 技能改的是 breakConditions[0].remainCount
  // 不设置它，所有回血技能（153 治愈 / 306 弃疗 等）都会被 heal() 直接 return 掉。
  if (st.hp != null) {
    const lifeMax = st.hpMax || st.hp;
    const life = new X.BreakCondition('player_life', lifeMax, null, false, null);
    life.remainCount = Math.max(0, Math.min(st.hp, lifeMax));
    p.breakConditions = [life];
  }

  e.currentAtk = st.enemyAtk;
  e.originalAtk = q.atk || 0;
  e.reduceAtkPerCombo = q.reduce_atk_per_combo || 0;
  e.hand.cards = [];

  // 【关键】恢复 buffState（FE9 的 wakarase/kuppuku 判定依赖它）
  if (st.playerBuffs) {
    for (const [key, val] of Object.entries(st.playerBuffs)) {
      if (val > 0) p.buffState.addBuffValue(key, val);
    }
  }
  if (st.enemyBuffs) {
    for (const [key, val] of Object.entries(st.enemyBuffs)) {
      if (val > 0) e.buffState.addBuffValue(key, val);
    }
  }
  // addBuffValue 会按 masterdata 重置 rest_turn，这里把真实剩余回合数写回去
  B.buffRestore(p.buffState, st.playerBuffRest);
  B.buffRestore(e.buffState, st.enemyBuffRest);
  const board = new X.Field(); board.cards = st.board.map(mkReal);
  const deck = new X.Field(); deck.cards = st.deck.map(mkReal);
  const discard = new X.Field(); discard.cards = st.discard.map(mkReal);
  let fe = st.fe;
  if (!fe) fe = makeFE(st.feId, q.params);
  const state2 = {
    player: p, enemy: e, board, deck, discard,
    phase: 'player_select',
    fieldEffect: { master: feMaster, internalState: fe ? JSON.parse(JSON.stringify(fe.internalState)) : {}, module: fe ? fe.module : null },
    quest: q,
    sendCardCountThisTurn: st.sendCount || 0,
    achievement: { judge: () => {} },
    thisTurnResult: () => ({ add: () => {}, update: () => {} }),
    updateScript: () => {},
    soundManager: { register: () => {} },
    checkGameEndScript: () => {},
    isGameEnd: () => false,
  };
  return { p, e, board, deck, discard, state2, q, feMaster, fe };
}

// 严格按源码 _sendToBoard 的顺序：
//   1) _drawAdditionalCard（抽牌进手牌）
//   2) _doSendToBoard（判定条件 → 从手牌移除 → 加入 board）
//   3) fieldEffect.module.onSendCard
function playCard(st, idx) {
  const R = buildState(st);
  const card = R.p.hand.cards[idx];
  if (!card) return null;

  // 1) 合法性（board 尚未加入这张）
  if (!new X.Stack().isValid(R.state2, R.board, card)) return null;

  // 2) 条件推进（判定时 board 不含这张）
  let conds = st.conds.map(c => ({ ...c }));
  let red = 0;
  if (conds.length > 0) {
    const bc = new X.BreakCondition(conds[0].type, conds[0].maxCount, conds[0].param1, true, null);
    bc.remainCount = conds[0].remainCount;
    try { red = bc.conditionModule.getCountReduction(R.state2, R.board, bc, card) || 0; } catch (e) { red = 0; }
    conds[0].remainCount = Math.max(0, conds[0].remainCount - red);
    if (conds[0].remainCount <= 0) conds.shift();
  }

  // 3) 补抽
  const drawN = Math.min(
    new X.AdditionalCard().amount(R.state2, card,
      R.feMaster.can_draw_by_last_card === true,
      R.feMaster.can_draw_by_hand_size === true),
    R.deck.cards.length
  );
  const drawn = R.deck.cards.splice(0, drawN);
  drawn.forEach(c => { c.reveal(); R.p.hand.cards.push(c); });

  // 4) 从手牌移除 + 加入 board
  const handIdx = R.p.hand.cards.indexOf(card);
  if (handIdx >= 0) R.p.hand.cards.splice(handIdx, 1);
  R.board.cards.push(card);

  // 5) FE onSendCard（此时 board 已含这张牌）
  let feInternal = R.fe ? JSON.parse(JSON.stringify(R.fe.internalState)) : {};
  if (R.fe && R.fe.module.onSendCard) {
    try {
      R.state2.sendCardCountThisTurn = st.sendCount || 0;
      R.fe.module.onSendCard(R.state2);
      feInternal = JSON.parse(JSON.stringify(R.state2.fieldEffect.internalState));
    } catch (e) { /* 某些 FE 需要额外字段，忽略 */ }
  }

  // 【关键】回写双方 buff（含剩余回合数，否则 wakarase 这类 1 回合 buff 永不过期）
  const enemySnap = B.buffSnap(R.e.buffState);
  const playerSnap = B.buffSnap(R.p.buffState);

  return {
    st: {
      ...st,
      hand: R.p.hand.cards.map(conv),
      board: R.board.cards.map(conv),
      deck: R.deck.cards.map(conv),
      discard: R.discard.cards.map(conv),
      conds,
      // 源码 judge.js:45291 —— 每打出一张牌，玩家 MP +1（在 onSendCard 之后结算）。
      // 之前漏掉这 +1，导致 MP 被 FE8 的 -3 扣穿，所有技能都用不出来。
      mp: Math.min(50, (R.p.specialPoint || 0) + 1),
      used: { ...R.p.usedSkillCountMap },
      enemyAtk: R.e.currentAtk,
      sendCount: (st.sendCount || 0) + 1,
      fe: R.fe ? { ...R.fe, internalState: feInternal } : null,
      // 回写玩家生命（回血类技能/事件改的是 breakConditions[0]）
      hp: R.p.breakConditions[0] ? R.p.breakConditions[0].remainCount : st.hp,
      enemyBuffs: enemySnap.map,
      enemyBuffRest: enemySnap.rest,
      playerBuffs: playerSnap.map,
      playerBuffRest: playerSnap.rest,
    },
    act: { type: 'play', key: CN(card), drawN },
    red,
  };
}

function expandPlays(st) {
  const out = []; const seen = new Set();
  for (let i = 0; i < st.hand.length; i++) {
    const k = CN(st.hand[i]);
    if (seen.has(k)) continue;
    seen.add(k);
    const r = playCard(st, i);
    if (r) out.push(r);
  }
  return out;
}

function scoreNode(st, cards, total0) {
  if (st.conds.length === 0) return 1e9;
  const c = st.conds[0];
  const p = (c.maxCount - c.remainCount) / Math.max(1, c.maxCount);
  const broken = total0 - st.conds.length;
  return p * 200 + broken * 500 + cards;
}

function searchTurn(st, opts) {
  const MS = (opts && opts.ms) || 250, BEAM = (opts && opts.beam) || 16, MAXD = (opts && opts.maxDepth) || 25;
  const deadline = Date.now() + MS;
  const total0 = st.conds.length;
  let beam = [{ st, path: [], cards: 0 }];
  let best = { st, path: [], cards: 0, sc: -1e18 };
  for (let d = 0; d < MAXD; d++) {
    if (Date.now() > deadline) break;
    const cand = [];
    for (const node of beam) {
      for (const mv of expandPlays(node.st)) {
        const cards = node.cards + 1;
        const sc = scoreNode(mv.st, cards, total0);
        const rec = { st: mv.st, path: node.path.concat([mv.act]), cards, sc };
        cand.push(rec);
        if (sc > best.sc) best = rec;
        if (mv.st.conds.length === 0) return { ...rec, solved: true };
      }
    }
    if (!cand.length) break;
    cand.sort((a, b) => b.sc - a.sc);
    const nb = []; const seen = new Set();
    for (const c of cand) {
      const k = c.st.hand.map(CN).sort().join(',') + '|' +
        (c.st.board.length ? CN(c.st.board[c.st.board.length - 1]) : '-') + '|' +
        c.st.conds.map(x => x.remainCount).join('.') + '|' + c.st.deck.length + '|' + c.st.mp;
      if (seen.has(k)) continue;
      seen.add(k); nb.push(c);
      if (nb.length >= BEAM) break;
    }
    beam = nb;
  }
  return { ...best, solved: best.st.conds.length === 0 };
}

// ────────────────────────────────────────────────────────────────
// 开局 instant 技能（关卡特性）
//
// 源码 judge.js:44419-44432：
//   ① FE 的 instant_skill_id   → 以「玩家」为 member 调用
//   ② quest.instant_skill_ids  → 以「敌方」为 member 调用
//      （注意 _target：effect_to_self=false 时实际命中玩家，例如 505 的 403 空虚把玩家 MP 设成 -99）
//   ③ 玩家已装备技能里 is_instant 的 → 以「玩家」为 member 调用
// ────────────────────────────────────────────────────────────────
function applySetupSkills(st) {
  const q = md.get('quests', st.questId) || {};
  const feMaster = md.get('field_effects', st.feId) || {};
  const list = [feMaster.instant_skill_id, ...(q.instant_skill_ids || [])];
  const playerInstant = (st.skillIds || []).filter(sid => {
    const sk = md.get('skills', sid);
    return sk && sk.is_instant;
  });
  if (!list.some(Boolean) && !playerInstant.length) return st;

  const R = buildState(st);
  const sf = new X.SkillFacade();
  const call = (member, sid) => { try { sf.invoke(R.state2, member, sid, null, false); } catch (e) { /* ignore */ } };
  if (feMaster.instant_skill_id) call(R.p, feMaster.instant_skill_id);
  for (const sid of (q.instant_skill_ids || [])) call(R.e, sid);
  for (const sid of playerInstant) call(R.p, sid);

  const pb = B.buffSnap(R.p.buffState), eb = B.buffSnap(R.e.buffState);
  return {
    ...st,
    hand: R.p.hand.cards.map(conv),
    deck: R.deck.cards.map(conv),
    discard: R.discard.cards.map(conv),
    mp: R.p.specialPoint,
    playerBuffs: pb.map, playerBuffRest: pb.rest,
    enemyBuffs: eb.map, enemyBuffRest: eb.rest,
    enemyAtk: R.e.currentAtk,
    fe: st.fe ? { ...st.fe, internalState: JSON.parse(JSON.stringify(R.state2.fieldEffect.internalState)) } : st.fe,
  };
}

// ────────────────────────────────────────────────────────────────
// 回合结束（源码 PhaseTurnEnd + nextPhaseNormal / judge.js:43687-43696）
//   ① FE.onTurnEnd
//   ② MP += 手牌数 × 5
//   ③ 手牌与 board 进弃牌堆，board 清空
//   ④ 弃牌堆合并回牌库（离线模型不洗牌：真机洗牌用 Math.random，离线无法复现）
// ────────────────────────────────────────────────────────────────
function turnEnd(st) {
  let cur = { ...st };
  if (cur.fe && cur.fe.module && cur.fe.module.onTurnEnd) {
    try {
      const R0 = buildState({ ...cur, phase: 'turn_end' });
      R0.state2.phase = 'turn_end';
      cur.fe.module.onTurnEnd(R0.state2);
      cur.fe = { ...cur.fe, internalState: JSON.parse(JSON.stringify(R0.state2.fieldEffect.internalState)) };
    } catch (e) { /* ignore */ }
  }
  const mp = Math.min(50, (cur.mp || 0) + cur.hand.length * 5);
  const merged = cur.discard.concat(cur.hand).concat(cur.board);
  return { ...cur, mp, hand: [], board: [], discard: [], deck: cur.deck.concat(merged) };
}

// ────────────────────────────────────────────────────────────────
// 回合开始（源码 PhaseTurnStart，judge.js:44463-44496）
//   ① discardCurse buff → 弃牌堆的普通牌上诅咒
//   ② 弃牌堆并入牌库
//   ③ drawCurse buff → 牌库顶 N 张上诅咒
//   ④ 抽 5 + buff("draw") 张（限 0~10）
//   ⑤ MP heal buff
//   ⑥ 敌方 ATK 复位
//   ⑦ 场景技能次数 refresh
//   ⑧ FE.onTurnStart
// ────────────────────────────────────────────────────────────────
function turnStart(st) {
  let cur = { ...st };

  // ①' buff 过期（源码 BuffState.turnDecay，在敌方回合结束时执行）
  //     wakarase rest_turn=1 → 下回合就没了；rest_turn=99 的永久 buff 不减
  let dcy = B.buffDecay(cur.playerBuffs, cur.playerBuffRest);
  cur.playerBuffs = dcy.map; cur.playerBuffRest = dcy.rest;
  dcy = B.buffDecay(cur.enemyBuffs, cur.enemyBuffRest);
  cur.enemyBuffs = dcy.map; cur.enemyBuffRest = dcy.rest;

  const buff = (k) => (cur.playerBuffs && cur.playerBuffs[k]) || 0;

  if (buff('discardCurse')) {
    cur.discard = cur.discard.map(c => (c.o && (c.o.square || c.o.ember || c.o.curse || c.o.purify)) ? c : { ...c, o: { ...(c.o || {}), curse: true } });
  }
  let deck = cur.deck.concat(cur.discard);
  const drawCurse = buff('drawCurse');
  if (drawCurse > 0) {
    deck = deck.map((c, i) => (i < drawCurse && !(c.o && (c.o.square || c.o.ember || c.o.purify)))
      ? { ...c, o: { ...(c.o || {}), curse: true } } : c);
  }

  let drawCount = 5 + buff('draw');
  drawCount = Math.min(Math.max(drawCount, 0), 10);
  const hand = deck.slice(0, drawCount);
  deck = deck.slice(drawCount);
  const mpHeal = buff('addMpAtTurnStart');
  const mp = Math.min(50, (cur.mp || 0) + mpHeal);

  cur = { ...cur, deck, discard: [], hand, mp, enemyAtk: (md.get('quests', cur.questId) || {}).atk || cur.enemyAtk, sendCount: 0 };
  if (cur.fe) cur = { ...cur, fe: { ...cur.fe, usedCount: 0 } };   // ⑦

  if (cur.fe && cur.fe.module && cur.fe.module.onTurnStart) {
    try {
      const R = buildState({ ...cur, phase: 'turn_start' });
      R.state2.phase = 'turn_start';
      cur.fe.module.onTurnStart(R.state2);
      cur.fe = { ...cur.fe, internalState: JSON.parse(JSON.stringify(R.state2.fieldEffect.internalState)) };
      cur.hand = R.p.hand.cards.map(conv);
      cur.deck = R.deck.cards.map(conv);
      cur.discard = R.discard.cards.map(conv);
      cur.mp = R.p.specialPoint;
    } catch (e) { /* ignore */ }
  }
  return cur;
}

module.exports = {
  X, md, CN, buildState, playCard, expandPlays, scoreNode, searchTurn,
  applySetupSkills, turnStart, turnEnd,
};
