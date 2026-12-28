// solver_live.js — 实时建议内核（整合 solver6/7/8 + 特殊条件启发式）
const B = require('../solver6_base.js');
const { X, md, CN } = B;
const S6 = require('../solver6.js');
const S8 = require('../solver8.js');

// 用 SkillFacade 调用玩家技能
function usePlayerSkill(st, sid, targetIdx) {
  const q = md.get('quests', st.questId) || {};
  const feMaster = md.get('field_effects', st.feId) || {};
  const p = new X.Member(true), e = new X.Member(false);
  p.specialPoint = st.mp;
  p.skillIds = st.skillIds || [];
  p.usedSkillCountMap = { ...(st.used || {}) };
  p.hand.cards = st.hand.map(B.mkReal);
  // 玩家生命是 breakConditions[0]（player_life），回血技能改的是它
  if (st.hp != null) {
    const life = new X.BreakCondition('player_life', st.hpMax || st.hp, null, false, null);
    life.remainCount = Math.max(0, Math.min(st.hp, st.hpMax || st.hp));
    p.breakConditions = [life];
  }
  e.currentAtk = st.enemyAtk; e.originalAtk = q.atk || 0;
  // V9: skills must start with the same public buffs as card transitions.
  for (const [key, value] of Object.entries(st.playerBuffs || {})) {
    if (value > 0) p.buffState.addBuffValue(key, value);
  }
  for (const [key, value] of Object.entries(st.enemyBuffs || {})) {
    if (value > 0) e.buffState.addBuffValue(key, value);
  }
  B.buffRestore(p.buffState, st.playerBuffRest);
  B.buffRestore(e.buffState, st.enemyBuffRest);
  const board = new X.Field(); board.cards = st.board.map(B.mkReal);
  const deck = new X.Field(); deck.cards = st.deck.map(B.mkReal);
  const discard = new X.Field(); discard.cards = (st.discard || []).map(B.mkReal);
  const fe = st.fe || B.makeFE(st.feId, q.params);
  const state2 = {
    player: p, enemy: e, board, deck, discard, phase: 'player_select',
    fieldEffect: { master: feMaster, internalState: fe ? JSON.parse(JSON.stringify(fe.internalState)) : {}, module: fe ? fe.module : null },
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
  try { ok = sf.canInvoke(state2, p, sid, tgtId); } catch (e) { return null; }
  if (!ok) return null;
  const bh = p.hand.cards.map(c => c.n + (c.suits || []).join('')).sort().join(',');
  const bm = p.specialPoint;
  try { sf.invoke(state2, p, sid, tgtId); } catch (e) { return null; }
  if (p.hand.cards.map(c => c.n + (c.suits || []).join('')).sort().join(',') === bh && p.specialPoint === bm) return null;
  const cv = c => ({ n: c.n, s: Array.isArray(c.suits) ? c.suits[0] : c.suits, o: { square: !!(c.options && c.options.square), ember: !!(c.options && c.options.ember), curse: !!(c.options && c.options.curse), purify: !!(c.options && c.options.purify) }, mana: c.manaValue || 0 });
  const pb = B.buffSnap(p.buffState), eb = B.buffSnap(e.buffState);
  return { st: { ...st, hand: p.hand.cards.map(cv), deck: deck.cards.map(cv), discard: discard.cards.map(cv), mp: p.specialPoint, used: { ...p.usedSkillCountMap }, hp: p.breakConditions[0] ? p.breakConditions[0].remainCount : st.hp, playerBuffs: pb.map, playerBuffRest: pb.rest, enemyBuffs: eb.map, enemyBuffRest: eb.rest }, act: { type: 'skill', id: sid, targetIdx: targetIdx ?? null, name: (md.get('skills', sid) || {}).name, key: '[' + sid + ']' } };
}

const GROW = new Set([111, 121, 122, 123, 124, 125, 132, 131, 113, 112]);

// 明确「对自己有害 / 无收益」的技能，不进候选。
// 其余技能一律按 masterdata 的 MP、limit_count、目标需求自动判断，
// 不再用白名单——白名单会把 164 种子、131 二十变、301 分割 这类关键技能挡在外面。
const BAD_SKILLS = new Set([
  155,                          // 过载：换 200 血但 MP-99
  401, 451,                     // 抽卡衰减：抽牌数下降（敌方专用，保险起见禁掉）
  403, 406, 456,                // 空虚/地陷：MP 归零或 -99
  407, 408, 410, 457, 458, 460, // 诅咒植入：给自己牌库上诅咒
  463, 464,                     // 闪光：清空自己的增益
  501,                          // 冻结：禁用自己的技能
]);

const MAX_TARGETS = 3;   // 需要选目标的技能最多试几张（控制分支）

// 本状态可用的「玩家技能 × 目标」候选
function skillCandidates(st) {
  const out = [];
  const hand = st.hand || [];
  for (const sid of (st.skillIds || [])) {
    if (BAD_SKILLS.has(sid)) continue;
    const sk = md.get('skills', sid);
    if (!sk) continue;
    if (sk.is_instant) continue;                                  // 开局特性，另行处理
    if (sk.is_field_effect) continue;                             // 场景技能走 invokeFieldEffect
    const used = (st.used && st.used[sid]) || 0;
    if (sk.limit_count != null && used >= sk.limit_count) continue;
    if ((st.mp || 0) < (sk.cost || 0)) continue;
    if (B.skillNeedsTarget(sid)) {
      if (!hand.length) continue;
      for (let i = 0; i < hand.length && i < MAX_TARGETS; i++) out.push({ sid, idx: i });
    } else {
      out.push({ sid, idx: null });
    }
  }
  return out;
}

// 场景技能的目标候选
function feTargets(st) {
  const fe = st.fe;
  if (!fe) return [];
  const skillId = fe.skillId;
  if (skillId == null) return [];
  if (!B.skillNeedsTarget(skillId)) return [null];
  const out = [];
  for (let i = 0; i < (st.hand || []).length && i < MAX_TARGETS; i++) out.push(i);
  return out;
}

// 手牌「可续链性」：每张牌能接上的其他牌数量（同花色 或 点数差≤1）
function connectivity(hand) {
  let n = 0;
  for (let i = 0; i < hand.length; i++) {
    const a = hand[i];
    if (!a || (a.o && a.o.ember)) continue;
    for (let j = 0; j < hand.length; j++) {
      if (i === j) continue;
      const b = hand[j];
      if (!b || (b.o && b.o.ember)) continue;
      if (a.s === b.s || Math.abs(a.n - b.n) <= 1) n++;
    }
  }
  return n;
}

// 技能的即时收益打分（叠加在 progressScore 之上）
function skillBonus(before, after, sid) {
  const sk = md.get('skills', sid) || {};
  let b = 0;
  // ① 手牌数量：这是连击链的「燃料」，也是多张数条件的核心
  b += (after.hand.length - before.hand.length) * 28;
  // ② 可续链程度（分割/单色调/重构 的价值都在这里）
  b += (connectivity(after.hand) - connectivity(before.hand)) * 2;
  // ③ MP 是下一回合的资源
  b += ((after.mp || 0) - (before.mp || 0)) * 0.8;
  // ④ 回血（306 弃疗 / 153 治愈）
  const dHp = (after.hp || 0) - (before.hp || 0);
  if (dHp > 0) b += dHp * 6;
  if (sk.effect_key1 === 'addMp' || sk.effect_key2 === 'addMp') b += 20;
  // ⑤ 没有任何净收益就别用技能
  if (b <= 0) b -= 10;
  return b;
}

// 特殊条件的进度评分（防止搜索器“看不到进展”）
function progressScore(st, cards) {
  if (st.conds.length === 0) return 1e9;
  const c0 = st.conds[0];
  const base = (c0.maxCount - c0.remainCount) / Math.max(1, c0.maxCount) * 200;
  const broken = (st._total0 || st.conds.length) - st.conds.length;
  let special = 0;
  const ist = st.fe && st.fe.internalState ? st.fe.internalState : {};
  const m = st.fe ? st.fe.feId : 0;
  if (m === 91 && ist.elementsMap) {
    const distinct = Object.values(ist.elementsMap).filter(v => v > 0).length;
    // full_element：必须先集齐 4 色。
    // 但注意判定发生在 onSendCard 之前，所以「差一色」时要选能补上那一色的牌。
    special = distinct * 250;
    if (distinct >= 3) {
      // 找出缺哪一色，并检查手牌是否能补
      const missing = Object.entries(ist.elementsMap).filter(([k, v]) => v === 0).map(([k]) => k);
      const last = st.board.length ? st.board[st.board.length - 1] : null;
      if (last && missing.includes(last.s)) special += 400;
    }
  }
  if (m === 90 && ist.mana !== undefined) special = ist.mana * 3;
  if (m === 6 && ist.mod) {
    // FE6 时钟：current 累加牌点，超过 mod 会 burst 受伤(30×次数)
    // 恰好等于 mod → perfect_count（+1 进度），然后 current=0, mod+=delta
    const cur = ist.current || 0;
    const mod = ist.mod;
    const last = st.board.length ? st.board[st.board.length - 1] : null;
    if (last) {
      const next = cur + last.n;
      if (next === mod) {
        special += 500;
      } else if (next > mod) {
        special -= 400;
      } else {
        const gap = mod - next;
        special += Math.max(0, 200 - gap * 15);
        if (gap <= 2) special -= 100;
      }
    }
  }
  if (m === 9 && ist.stanceLimit) {
    special = Math.abs(ist.stance) * 2;
  }
  if (m === 8) {
    // FE8「焰障+」：煤(ember) 不能与任何牌连击，是死牌；
    // ◇(square) 免疫「每出牌手牌-1」，且 0 点也能打出，是最好的续链材料。
    // 熔炉(308，5MP) 把手上所有煤变 ◇ —— 有煤且 MP 够时，熔炉就是救命续链。
    const ember = st.hand.filter(c => c.o && c.o.ember).length;
    const square = st.hand.filter(c => c.o && c.o.square).length;
    special += square * 45 - ember * 35;
    if (ember > 0 && (st.mp || 0) >= 5) special += 120;
  }

  // 【按条件类型专项加权】
  const t = c0.type;
  if (t === 'combo_every_times' || t === 'combo_value' || t === 'on_square_combo_value') {
    // 连击类：当前 board 长度就是进度，且必须尽量长
    special += st.board.length * 25;
  }
  if (t === 'combo_without_wakarase_or_kuppuku') {
    // 需要刚好 param1 连击，且整条链都不能触发 wakarase / kuppuku。
    // 源码（ComboWithoutWakaraseOrKuppukuBreakCondition）：
    //   ① 只有 combo === param1 才判定（多打一张就归零，不是越长约好）
    //   ② 判定时敌方不能已有 wakarase、玩家不能已有 kuppuku
    //   ③ 第 param1 张本身也不能让 stance 越过 ±limit（_willOccurEventName）
    // 注意：wakarase 只持续 1 回合，kuppuku 会被 FE9 onTurnStart 清掉，
    //       所以「本回合中招」只废这一回合，不是整场报废。
    const hasBad = (st.enemyBuffs && st.enemyBuffs.wakarase > 0) || (st.playerBuffs && st.playerBuffs.kuppuku > 0);
    const need = c0.param1 || 5;
    const lim = ist.stanceLimit || 10;
    const stance = ist.stance || 0;      // 有符号：♠加分，♥减分
    const left = Math.max(0, lim - stance);    // 还能加多少点
    const right = Math.max(0, lim + stance);   // 还能减多少点
    const boardN = st.board.length;
    const last = boardN ? st.board[boardN - 1] : null;

    // 本回合已不可能破这条 → 转为「少掉血」：尽量多出牌
    if (hasBad || boardN > need) {
      special += boardN * 18;
      return base + broken * 500 + cards + special - (hasBad ? 200 : 100);
    }
    if (boardN === need - 1 && last) {
      // 最后一张必须落在安全区（否则这一击就触发 buff，白打）
      const safe = !(last.s === 's' || last.s === 'h')
        || (last.s === 's' && last.n < left)
        || (last.s === 'h' && last.n < right);
      special += safe ? 900 : -900;
    } else if (boardN > 0 && last) {
      // 中间牌：必须给最后一张留余量
      const margin = 3;
      if (last.s === 's') special += (left - last.n >= margin) ? 60 : -500;
      else if (last.s === 'h') special += (right - last.n >= margin) ? 60 : -500;
      else special += 20;                // 特殊牌不动 stance
    }
    if (boardN === need) special += 400;
    special += boardN * 12;
    return base + broken * 500 + cards + special;
  }
  if (t === 'continuous_kuppuku' || t === 'kuppuku_after_wakarase' || t === 'wakarase_or_kuppuku') {
    const lim = ist.stanceLimit || 10;
    const stance = ist.stance || 0;   // 有符号：♠加分，♥减分
    const hasKup = (st.playerBuffs && st.playerBuffs.kuppuku > 0);
    const hasWak = (st.enemyBuffs && st.enemyBuffs.wakarase > 0);

    if (t === 'continuous_kuppuku') {
      // 必须在同一回合内触发两次 kuppuku（onTurnStart 会清 buff）
      // 第一次：stance 走到 -lim；重置后 stanceLimit += 2
      // 第二次：再走到 -(lim+2)
      if (!hasKup) {
        // 还没拿到 buff：优先往负方向走
        special += Math.max(0, 100 - Math.max(0, lim + stance) * 10);
      } else {
        // 已有 buff：再往负方向走一次
        special += Math.max(0, 120 - Math.max(0, lim + stance) * 12);
      }
    } else if (t === 'kuppuku_after_wakarase') {
      // 需要敌方有 wakarase，然后再触发 kuppuku
      if (!hasWak) {
        // 先拿 wakarase：stance 越接近 +lim 越好
        special += Math.max(0, 60 - Math.max(0, lim - stance) * 6);
      } else {
        // 已有 wakarase，转向 kuppuku：走到 -lim
        special += Math.max(0, 80 - Math.max(0, lim + stance) * 8);
      }
    } else {
      // wakarase_or_kuppuku：任一方向都行
      const dPos = Math.max(0, lim - stance);
      const dNeg = Math.max(0, lim + stance);
      special += Math.max(0, 60 - Math.min(dPos, dNeg) * 5);
    }
  }
  if (t === 'square' || t === 'continuous_square' || t === 'on_square_combo_value') {
    // 需要 ◇ 牌
    special += st.hand.filter(c => c.o && c.o.square).length * 150;
  }
  if (t === 'purify' || t === 'purify_multi') {
    special += st.hand.filter(c => c.o && c.o.purify).length * 150;
  }
  if (t === 'curse') {
    special += st.hand.filter(c => c.o && c.o.curse).length * 150;
  }
  if (t === 'has_ember') {
    special += st.hand.filter(c => c.o && c.o.ember).length * 150;
  }
  if (t === 'make_poker_hand' || t === 'make_poker_hand_strong') {
    // 扑克牌型：board 上的牌越多越好（能组出牌型的概率↑）
    special += st.board.length * 20;
  }
  // 【FE7 诅咒】打 curse 牌会累加诅咒层数，伤害 = 层数 × 5（递进！）
  if (m === 7) {
    const last = st.board.length ? st.board[st.board.length - 1] : null;
    const curseLv = (st.playerBuffs && st.playerBuffs.curse) || 0;
    if (last && last.o && last.o.curse) {
      special -= (curseLv + 1) * 5 * 20;   // 扣血 + 诅咒惩罚，重罚！
    }
    if (last && last.o && last.o.purify) {
      special += 120;
    }

    if (c0.type === 'first_not_curse') {
      if (st.board.length === 0) {
        if (st.hand.some(c => !c.o.curse)) {
          special += st.hand.filter(c => !c.o.curse).length * 80;
        } else {
          special -= 600;
        }
      } else {
        special -= 100 + curseLv * 100;
      }
    }
  }

  // 【205 专项】combo_every_times 阶段必须攒够连击数
  if (c0.type === 'combo_every_times') {
    const need = c0.param1 || 1;   // 每 need 张触发一次
    const have = st.board.length + 1;
    const toNext = need - (have % need);
    if (toNext <= 2) {
      special += 120;   // 快到触发点，鼓励继续连
    } else {
      special += Math.min(have, need) * 8;
    }
    special += st.board.length * 4;
  }

  // 【生存优先】只在 HP 危险时才强调免伤张数
  const quest0 = md.get('quests', st.questId) || {};
  const reduce0 = quest0.reduce_atk_per_combo || 1;
  const needCards = Math.ceil((st.enemyAtk || 0) / reduce0);
  if (needCards > 0 && st.hp != null) {
    const danger = st.hp <= (st.enemyAtk || 0) * 2;   // 两回合内会死
    if (danger) {
      const have = st.board.length;
      special += Math.min(have, needCards) * 40;
    }
  }

  // 【FE4 数字效果】避免致命点数（3=MP-3, 6=受6伤, 9=敌方ATK+9）
  if (m === 4 && Array.isArray(quest0.params)) {
    const last = st.board.length ? st.board[st.board.length - 1] : null;
    if (last) {
      const n = last.n;
      if (n === 6) special -= 300;        // 自己受 6 伤（可能致死）
      else if (n === 9) special -= 250;   // 敌方 ATK 永久 +9
      else if (n === 3) special -= 60;    // MP -3
      else if (n === 1) special += 40;    // 抽 1 张
      else if (n === 7) special += 50;    // 第7连击抽 2 张
      else if (n === 5) special += 40;    // 直接减目标计数
    }
  }

  return base + broken * 500 + cards + special;
}

function searchTurn(st, opts) {
  const MS = (opts && opts.ms) || 900;
  const BEAM = (opts && opts.beam) || 16;
  const MAXD = (opts && opts.maxDepth) || 22;
  const deadline = Date.now() + MS;
  const total0 = st.conds.length;
  st._total0 = total0;

  let beam = [{ st, path: [], cards: 0 }];
  let best = { st, path: [], cards: 0, sc: -1e18 };

  for (let d = 0; d < MAXD; d++) {
    if (Date.now() > deadline) break;
    const cand = [];
    for (const node of beam) {
      for (const mv of S6.expandPlays(node.st)) {
        const cards = node.cards + 1;
        const sc = progressScore(mv.st, cards);
        const rec = { st: mv.st, path: node.path.concat([mv.act]), cards, sc };
        cand.push(rec);
        if (sc > best.sc) best = rec;
        if (mv.st.conds.length === 0) return { ...rec, solved: true };
      }
      // 玩家技能（含「需要选牌」的技能目标枚举）
      for (const { sid, idx } of skillCandidates(node.st)) {
        if (Date.now() > deadline) break;
        const r = usePlayerSkill(node.st, sid, idx);
        if (!r) continue;
        cand.push({
          st: r.st,
          path: node.path.concat([r.act]),
          cards: node.cards,
          sc: progressScore(r.st, node.cards) + skillBonus(node.st, r.st, sid),
        });
      }
      // 场景技能（含目标枚举；次数上限在 invokeFieldEffect 内部判断）
      for (const idx of feTargets(node.st)) {
        if (Date.now() > deadline) break;
        const fr = S8.invokeFieldEffect(node.st, idx);
        if (!fr) continue;
        cand.push({
          st: fr.st,
          path: node.path.concat([fr.act]),
          cards: node.cards,
          sc: progressScore(fr.st, node.cards) + skillBonus(node.st, fr.st, fr.act.id),
        });
      }
    }
    if (!cand.length) break;
    cand.sort((a, b) => b.sc - a.sc);
    const nb = []; const seen = new Set();
    for (const c of cand) {
      const k = c.st.hand.map(CN).sort().join(',') + '|' +
        (c.st.board.length ? CN(c.st.board[c.st.board.length - 1]) : '-') + '|' +
        c.st.conds.map(x => x.remainCount).join('.') + '|' + c.st.deck.length + '|' + c.st.mp + '|' +
        (c.st.fe ? (c.st.fe.skillId ?? '-') + ':' + (c.st.fe.usedCount || 0) : '') + '|' +
        JSON.stringify(c.st.fe ? c.st.fe.internalState : {});
      if (seen.has(k)) continue;
      seen.add(k); nb.push(c);
      if (nb.length >= BEAM) break;
    }
    beam = nb;
  }
  return { ...best, solved: best.st.conds.length === 0 };
}

module.exports = {
  X, md, CN, usePlayerSkill, searchTurn, progressScore, skillBonus,
  skillCandidates, feTargets,
};
