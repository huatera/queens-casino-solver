// solver6.js — 支持全部 FE 模块的通用求解器
//
// 相比 solver5 新增：
//   1) 出牌后调用 FE.onSendCard（推动 FE 内部状态，如 FE6 的 mod/current、FE9 的 stance）
//   2) 回合切换调用 FE.onTurnStart / onTurnEnd
//   3) 支持 perfect_count / purify / curse / has_ember / wakarase 等条件类型
const fs = require('fs');
const vm = require('vm');
const ENGINE = require('path').join(__dirname, 'judge.js');
let _c = null;
function loadFull() {
  if (_c) return _c;
  const config = require('./config');
  if (!fs.existsSync(ENGINE)) throw Error('尚未准备一代规则文件，请先运行 npm run extract。');
  const source = fs.readFileSync(ENGINE, 'utf8');
  if (config.sha256(source) !== config.engineHash) throw Error('本地 judge.js 与已验证版本不符。');
  const noop = () => {};
  // The offline VM has no UI countdown. Keep the simulated clock fixed so that
  // equivalent paths normalize to the same key even in timed chapters.
  class SimulationDate extends Date {
    constructor(...args) { super(...(args.length ? args : [1000000])); }
    static now() { return 1000000; }
  }
  const ctx = {
    console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
    // The showdown animation requests localized labels. Scoring uses FantasyPoker.
    systemText: { t: {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    module: { exports: {} }, exports: {},
    Date: SimulationDate, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error,
    Promise, Map, Set, Symbol, parseInt, parseFloat, isNaN, isFinite,
    encodeURIComponent, decodeURIComponent,
  };
  ctx.globalThis = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  const exporter = `
;globalThis.__X__ = {
  Masterdata, Masterdata$1, State, Controller, PhaseStateMachine, Card$1, Field, Member, BuffState, TurnResult,
  Stack, Break$1, AdditionalCard, SkillFacade, BreakCondition,
  FieldEffect, Judge, Evaluation, FantasyPoker, PokerHand$1, PokerCard,
  Savedata, Achievement, SoundManager,
  FieldEffectCharacter2, FieldEffectCharacter3, FieldEffectCharacter4, FieldEffectCharacter5,
  FieldEffectCharacter6, FieldEffectCharacter7, FieldEffectCharacter8, FieldEffectCharacter9,
  FieldEffectCharacter51, FieldEffectCharacter81, FieldEffectCharacter90, FieldEffectCharacter91, FieldEffectCharacter99,
  elementSuitForSequence: (typeof elementSuitForSequence !== 'undefined' ? elementSuitForSequence : null),
  elementSuitForPair: (typeof elementSuitForPair !== 'undefined' ? elementSuitForPair : null)
};
`;
  vm.runInContext(source + exporter, ctx, {filename:'judge.js', timeout:10000});
  _c = ctx.__X__;
  return _c;
}

const X = loadFull();
const md = new X.Masterdata();

const CN = c => {
  if (!c) return '?';
  if (typeof c.s === 'string') return c.n + c.s;
  if (Array.isArray(c.suits)) return c.n + c.suits.join('');
  return c.n + String(c.suits);
};
const OPT = c => ({ square: !!(c.options&&c.options.square), ember: !!(c.options&&c.options.ember), curse: !!(c.options&&c.options.curse), purify: !!(c.options&&c.options.purify) });
const mkReal = c => {
  const card = new X.Card$1(c.n, [c.s], true, { ...(c.o||{}) });
  if (c.mana) card.manaValue = c.mana;
  return card;
};
const conv = c => ({ n: c.n, s: Array.isArray(c.suits) ? c.suits[0] : c.suits, o: OPT(c), mana: c.manaValue || 0 });

// 建立 FE 对象
const FE_CLASS = {
  2: X.FieldEffectCharacter2, 3: X.FieldEffectCharacter3, 4: X.FieldEffectCharacter4,
  5: X.FieldEffectCharacter5, 6: X.FieldEffectCharacter6, 7: X.FieldEffectCharacter7,
  8: X.FieldEffectCharacter8, 9: X.FieldEffectCharacter9, 51: X.FieldEffectCharacter51,
  81: X.FieldEffectCharacter81, 90: X.FieldEffectCharacter90, 91: X.FieldEffectCharacter91,
  99: X.FieldEffectCharacter99,
};

function makeFE(feId, questParams) {
  const Cls = FE_CLASS[feId];
  if (!Cls) return null;
  const m = new Cls();
  const st = m.initInternalState ? m.initInternalState({ params: questParams || [] }) : {};
  const master = md.get('field_effects', feId) || {};
  // skillId：当前场景技能（304/305/307 会运行时切换，不能只读 master）
  // usedCount：本回合已用次数（源码 FieldEffect，回合开始 refresh()）
  return { module: m, internalState: st, feId, skillId: master.active_skill_id ?? null, usedCount: 0 };
}

// 场景技能每回合可用次数（源码 FieldEffect.maxActivateCount）
function feMaxActivate(fe, playerBuffs) {
  if (!fe) return 0;
  const master = md.get('field_effects', fe.feId) || {};
  const base = master.active_skill_count_per_turn || 0;
  const extra = (playerBuffs && playerBuffs.addFieldEffectSkillCount) || 0;
  return base + extra;
}

// 本回合还剩几次（源码 FieldEffect.restActivateCount）
function feRestActivate(fe, playerBuffs) {
  return Math.max(0, feMaxActivate(fe, playerBuffs) - ((fe && fe.usedCount) || 0));
}

// ── buff 快照 / 过期 ──
// 源码 judge.js:43228  BuffState.turnDecay()：restTurn !== 99 的每回合 -1，<=0 移除。
// 但 `{key: value}` 的扁平 map 丢掉了剩余回合数，所以 wakarase(rest_turn=1) 会永不过期。
// 这里同时记录 rest，供 turnStart 递减。
function buffSnap(buffState) {
  const map = {}, rest = {};
  for (const b of (buffState && buffState.buffs) || []) {
    const k = b.master.key;
    const v = (b.effectValue != null ? b.effectValue : (b.value || 1));
    map[k] = (map[k] || 0) + v;
    rest[k] = (b.restTurn != null ? b.restTurn : (b.master.rest_turn != null ? b.master.rest_turn : 99));
  }
  return { map, rest };
}

function buffDecay(map, rest) {
  const nm = {}, nr = {};
  for (const k of Object.keys(map || {})) {
    let r = (rest && rest[k] != null) ? rest[k] : 99;
    if (r !== 99) r -= 1;
    if (r > 0) { nm[k] = map[k]; nr[k] = r; }
  }
  return { map: nm, rest: nr };
}

// 把 rest 剩余的回合数回写到真实 buffState（buildState 用 addBuffValue 会重置 restTurn）
function buffRestore(buffState, rest) {
  if (!buffState || !rest) return;
  for (const b of buffState.buffs) {
    const r = rest[b.master.key];
    if (r != null && r > 0) b.restTurn = r;
  }
}
// 技能是否需要指定手牌目标（源码靠 has_reference + effect_key 里的 discardTarget/monotone/... 判定）
function skillNeedsTarget(skillId) {
  const sk = md.get('skills', skillId);
  if (!sk) return false;
  if (sk.has_reference === true) return true;
  const keys = [sk.effect_key1, sk.effect_key2].filter(Boolean);
  return keys.some(k => ['discardTarget', 'monotone', 'changeCardValue', 'split',
    'countup', 'countdown', 'flip', 'superSearch', 'blaze', 'trade'].includes(k));
}

function fromSnapshot(snap) {
  const tp = c => ({ n: c.n, s: c.s, o: { square: !!c.sq, ember: !!c.em, curse: !!c.cu, purify: !!c.pu }, mana: c.mana||0 });
  const q = md.get('quests', snap.questId) || {};
  return {
    questId: snap.questId, feId: snap.feId,
    hand: (snap.playerHand||[]).map(tp),
    board: (snap.boardCards||[]).map(tp),
    deck: (snap.deck||[]).map(tp),
    discard: (snap.discard||[]).map(tp),
    conds: (snap.conds||[]).map(c=>({ type:c.type, maxCount:c.max, remainCount:c.remain, param1:c.param1??null })),
    mp: snap.mp||0, used:{}, skillIds: snap.playerSkills||[],
    hp: snap.hpRemain, hpMax: snap.hpMax, enemyAtk: snap.enemyAtk,
    fe: makeFE(snap.feId, q.params),
  };
}

module.exports = {
  X, md, CN, OPT, mkReal, conv, makeFE, fromSnapshot, FE_CLASS,
  feMaxActivate, feRestActivate, skillNeedsTarget,
  buffSnap, buffDecay, buffRestore,
};
