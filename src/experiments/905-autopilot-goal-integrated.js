// autopilot_core.js — 自动打牌内核（修复版）
//
// 修复：
//   1) 花色正则支持 'u'（特殊牌/无花色）
//   2) 返回卡牌在手上的唯一标识（n + s + square），避免歧义
//   3) 快照状态指纹（用于 hook 检测“卡住不动”）
const B = require('../solver6_base.js');
const LIVE = require('../solver_live.js');
const S6 = require('../solver6.js');
const { X, md, CN } = B;
const NO_PEEK = process.env.QS_NO_PEEK === '1';
const SAMPLE_COUNT_905 = 31;
// Keep the default sampled-search deadline within the baseline's 900 ms
// per decision budget. Override only in isolated experiments.
const SAMPLE_MS_905 = Math.max(1, Number(process.env.QS_905_SAMPLE_MS || Math.floor(900 / SAMPLE_COUNT_905)));

// 需要指定目标牌的技能：改由 masterdata 判定（B.skillNeedsTarget），不再硬编码。
// 旧的 NEED_TARGET 只写了 123/124/131/132，漏掉了 分割(301)/计数上升(304)/弃疗(306)/翻转(310) 等。

function snapToState(snap) {
  const q = md.get('quests', snap.questId) || {};
  const tp = c => ({ n: c.n, s: c.s, o: { square: !!c.sq, ember: !!c.em, curse: !!c.cu, purify: !!c.pu }, mana: c.mana || 0 });
  const fe = B.makeFE(snap.feId, q.params);
  if (fe && snap.feInternal) {
    try { fe.internalState = JSON.parse(JSON.stringify(snap.feInternal)); } catch (e) {}
  }
  if (fe) {
    fe.usedCount = snap.feUsed || 0;                 // 本回合已用次数
    if (snap.feSkillId != null) fe.skillId = snap.feSkillId;  // 304/305/307 会切换
  }
  return {
    questId: snap.questId,
    feId: snap.feId,
    hand: (snap.playerHand || []).map(tp),
    board: (snap.boardCards || []).map(tp),
    deck: (snap.deck || []).map(tp),
    discard: (snap.discard || []).map(tp),
    conds: (snap.conds || []).map(c => ({ type: c.type, maxCount: c.max, remainCount: c.remain, param1: c.param1 ?? null })),
    mp: snap.mp || 0,
    used: snap.usedSkills || {},
    playerBuffs: snap.playerBuffs || {},
    enemyBuffs: snap.enemyBuffs || {},
    playerBuffRest: {},   // 快照没带剩余回合数，缺失时按 masterdata 的 rest_turn 处理
    enemyBuffRest: {},
    skillIds: snap.playerSkills || snap.skillIds || [],
    hp: snap.hpRemain, hpMax: snap.hpMax,
    enemyAtk: snap.enemyAtk,
    sendCount: snap.sendCount || 0,
    fe,
  };
}

// 解析 CN() 产出的 key：点数 + 花色(可为 u) + 可选标记
function parseKey(key) {
  const m = String(key).match(/^(\d+)([a-z]*)$/);
  if (!m) return null;
  return { n: parseInt(m[1], 10), s: m[2] || null };
}

// 在 st.hand 里找与 key 对应的下标（用真实的 CN 比较，最可靠）
function findIdx(st, key) {
  for (let i = 0; i < st.hand.length; i++) {
    if (CN(st.hand[i]) === key) return i;
  }
  return -1;
}

// 计划缓存：一次搜索给出多条指令，后续逐步执行（不重复搜索）
let planCache = { questId: 0, turn: 0, key: '', steps: [] };
let integratedRootSkips = 0;

// Isolated quest-905 experiment: estimate unknown draws by sampling possible
// orders from the observed two-suit deck multiset (two copies of each rank/suit).
// The real deck array remains empty in every bridge snapshot; only a voted
// action is sent, then the state is observed again.
function sampled905Action(snap, skills) {
  if (process.env.QS_905_SAMPLED !== '1' || snap.questId !== 905 || (snap.deck || []).length !== 0) return null;

  const pool = [];
  for (let n = 1; n <= 10; n++) {
    for (const s of ['s', 'h']) {
      pool.push({ n, s, o: {}, mana: 0 });
      pool.push({ n, s, o: {}, mana: 0 });
    }
  }
  const known = [...(snap.playerHand || []), ...(snap.boardCards || []), ...(snap.discard || [])];
  for (const card of known) {
    const suit = (card.suits && card.suits.length) ? card.suits[0] : card.s;
    const idx = pool.findIndex(c => c.n === card.n && c.s === suit);
    if (idx >= 0) pool.splice(idx, 1);
  }
  if (pool.length !== snap.deckCount) return null;

  let seed = 2166136261;
  for (const ch of JSON.stringify([snap.playerHand, snap.conds, snap.deckCount])) {
    seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619) >>> 0;
  }
  const random = () => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const votes = new Map();
  for (let sample = 0; sample < SAMPLE_COUNT_905; sample++) {
    const deck = pool.slice();
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const simulated = snapToState(snap);
    simulated.skillIds = skills;
    simulated.deck = deck;
    let result;
    try { result = LIVE.searchTurn(simulated, { ms: SAMPLE_MS_905, beam: 32, maxDepth: 60 }); }
    catch (e) { continue; }
    const action = result.path && result.path[0];
    if (!action) continue;
    const key = [action.type, action.id || '', action.key || '', action.targetIdx ?? ''].join('|');
    const vote = votes.get(key) || { action, count: 0, score: 0 };
    vote.count++;
    vote.score += result.sc || 0;
    votes.set(key, vote);
  }
  const winner = [...votes.values()].sort((a, b) => b.count - a.count || b.score / b.count - a.score / a.count)[0];
  return winner && winner.count >= 16 ? winner : null;
}

function sampledActionCommand(vote, st) {
  const a = vote.action;
  const note = 'no-peek sampled action ' + vote.count + '/' + SAMPLE_COUNT_905;
  if (a.type === 'play') {
    const key = String(a.key);
    const idx = findIdx(st, key);
    if (idx < 0) return null;
    const card = st.hand[idx];
    return { kind: 'play', n: card.n, s: card.s, sq: !!(card.o && card.o.square), idx, key, note };
  }
  const mkTarget = (idx) => (idx != null && idx >= 0 && st.hand[idx])
    ? { n: st.hand[idx].n, s: st.hand[idx].s, sq: !!(st.hand[idx].o && st.hand[idx].o.square), idx }
    : null;
  if (a.type === 'skill') {
    const sid = a.id || (String(a.key || '').match(/\[(\d+)\]/) || [])[1];
    const id = typeof sid === 'string' ? parseInt(sid, 10) : sid;
    let target = mkTarget(a.targetIdx);
    if (!target && B.skillNeedsTarget(id) && st.hand.length) target = mkTarget(0);
    return { kind: 'skill', id, key: a.key, target, note };
  }
  if (a.type === 'fe') {
    return { kind: 'fe', id: a.id || (st.fe && st.fe.skillId) || null, key: a.key, target: mkTarget(a.targetIdx), note };
  }
  return { kind: 'endTurn', note };
}

function stateKey(snap) {
  return (snap.questId || 0) + '|' + (snap.turn || 0) + '|' +
    (snap.playerHand || []).map(c => c.n + c.s).join(',') + '|' +
    (snap.boardCards || []).length + '|' + (snap.mp || 0);
}

function next(snap) {
  if (!snap || !snap.questId) return { kind: 'endTurn' };
  if (snap.phase !== 'player_select') return { kind: 'nextPhase' };

  let st;
  try { st = snapToState(snap); } catch (e) { return { kind: 'endTurn', err: 'state build: ' + e.message }; }

  if (st.conds.length === 0) { planCache.steps = []; return { kind: 'endTurn', note: 'all conds done' }; }

  const avail = filterAvailableSkills(st);
  const chanceVote = sampled905Action(snap, avail);
  if (chanceVote) {
    const command = sampledActionCommand(chanceVote, st);
    if (command) {
      planCache.steps = [];
      return command;
    }
  }

  const curKey = stateKey(snap);

  // ① 计划缓存命中：直接出下一步
  if (planCache.questId !== snap.questId || planCache.turn !== snap.turn) planCache.steps = [];
  if (planCache.key && planCache.steps.length > 0) {
    const step = planCache.steps[0];
    // 验证这一步在当前手牌里还可行
    const idx = findIdx(st, step.key);
    if (idx >= 0) {
      planCache.steps.shift();
      const card = st.hand[idx];
      return {
        kind: 'play', n: card.n, s: card.s, sq: !!(card.o && card.o.square),
        idx, key: step.key, note: NO_PEEK ? 'no-peek visible-state' : 'cached(' + planCache.steps.length + ' left)',
      };
    }
    // 不可行了 → 清空重搜
    planCache.steps = [];
  }

  // ③ 手牌为空或无法出牌 → 结束回合
  if (!st.hand.length || (avail.length === 0 && !st.hand.length)) {
    planCache.steps = [];
    return { kind: 'endTurn', note: 'hand empty' };
  }

  // Isolated 905 integration experiment: when the draw-only loadout has no
  // visible playable card, the frozen beam search can only endTurn because
  // its solver deck is intentionally empty. Check that condition once and
  // let the paired chance search spend the saved work at this same root.
  const equipped = snap.playerSkills || snap.skillIds || [];
  if (process.env.QS_905_GOAL_INTEGRATED === '1' && snap.questId === 905 && snap.feId === 9
    && equipped.length > 0 && equipped.every(id => [111, 122, 123, 124].includes(id))) {
    if (S6.expandPlays(st).length === 0) {
      integratedRootSkips++;
      planCache.steps = [];
      return { kind: 'endTurn', note: '905 integrated goal search owns stalled-root budget' };
    }
  }

  // ② 重新搜索整条计划
  const searchSt = Object.assign({}, st, { skillIds: avail });

  let res;
  try {
    res = LIVE.searchTurn(searchSt, { ms: 900, beam: 32, maxDepth: NO_PEEK ? 1 : 60 });
  } catch (e) {
    return { kind: 'endTurn', err: 'search: ' + e.message };
  }

  const path = res.path || [];
  if (!path.length) return { kind: 'endTurn', note: 'no move' };

  // 仅缓存下一个技能之前的连续出牌；不能跳过技能执行其后的牌。
  const followingPlays = [];
  for (const step of path.slice(1)) {
    if (step.type !== 'play') break;
    followingPlays.push(step);
  }
  planCache = {
    questId: snap.questId, turn: snap.turn, key: curKey,
    steps: followingPlays,
  };

  const a = path[0];
  if (a.type === 'play') {
    const key = String(a.key);
    const idx = findIdx(st, key);
    if (idx < 0) return { kind: 'endTurn', err: 'key not in hand: ' + key };
    const card = st.hand[idx];
    return {
      kind: 'play', n: card.n, s: card.s, sq: !!(card.o && card.o.square),
      idx, key, note: (NO_PEEK ? 'no-peek visible-step' : 'plan(' + planCache.steps.length + ' left)') + ' score=' + Math.round(res.sc || 0),
    };
  }

  // 技能目标：直接用搜索选定的那张牌（旧代码是「挑最小点数」，对 单色调/分割/翻转 都是错的）
  const mkTarget = (idx) => (idx != null && idx >= 0 && st.hand[idx])
    ? { n: st.hand[idx].n, s: st.hand[idx].s, sq: !!(st.hand[idx].o && st.hand[idx].o.square), idx }
    : null;

  if (a.type === 'skill') {
    const sid = a.id || (String(a.key || '').match(/\[(\d+)\]/) || [])[1];
    const id = typeof sid === 'string' ? parseInt(sid, 10) : sid;
    let target = mkTarget(a.targetIdx);
    if (!target && B.skillNeedsTarget(id) && st.hand.length) target = mkTarget(0);  // 兜底
    planCache.steps = [];   // 技能后状态变化大，清缓存
    return { kind: 'skill', id, key: a.key, target, note: NO_PEEK ? 'no-peek visible-step skill' : 'skill' };
  }

  if (a.type === 'fe') {
    planCache.steps = [];
    return { kind: 'fe', id: a.id || (st.fe && st.fe.skillId) || null, key: a.key, target: mkTarget(a.targetIdx), note: NO_PEEK ? 'no-peek visible-step fe' : 'fe' };
  }
  return { kind: 'endTurn' };
}
// ── 技能可用性预筛 ──
function filterAvailableSkills(st) {
  const out = [];
  for (const sid of (st.skillIds || [])) {
    const sk = md.get('skills', sid);
    if (!sk) continue;
    if (sk.is_instant || sk.is_field_effect) continue;   // 开局特性 / 场景技能不走这里
    // MP 检查
    if ((st.mp || 0) < (sk.cost || 0)) continue;
    // 次数检查（游戏内部 usedSkillCountMap）
    const used = (st.used && st.used[sid]) || 0;
    if (sk.limit_count && used >= sk.limit_count) continue;
    // 手牌为空时，需要目标的技能不能用
    if (B.skillNeedsTarget(sid) && (!st.hand || st.hand.length === 0)) continue;
    out.push(sid);
  }
  return out;
}

function resetPlan() {
  planCache = { questId: 0, turn: 0, key: '', steps: [] };
}

function getDiagnostics() { return { integratedRootSkips }; }

module.exports = { next, snapToState, findIdx, parseKey, resetPlan, getDiagnostics };
