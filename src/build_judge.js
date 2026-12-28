// build_judge.js — 在 PC 上从本机游戏 bundle 抽取规则引擎
const fs = require('fs');
const path = require('path');

const config = require('./config');
const SRC = [config.bundle, config.bundle+'.qs.bak'].map(file => path.join(config.assets,file))
  .find(file => fs.existsSync(file) && config.sha256(fs.readFileSync(file)) === config.bundleHash);
if (!SRC) {
  console.error('找不到匹配的一代 1.4.0 规则文件，请检查 QUEENS_CASINO_APP 和游戏版本。');
  process.exit(1);
}
const OUT = path.join(__dirname,'judge.js');
const src = fs.readFileSync(SRC, 'utf-8');

const declRe = /^(?:class|const|let|var|function)\s+([A-Za-z_$][\w$]*)/gm;
const marks = [];
let m;
while ((m = declRe.exec(src)) !== null) marks.push({ name: m[1], start: m.index });
for (let i = 0; i < marks.length; i++) marks[i].end = (i + 1 < marks.length) ? marks[i + 1].start : src.length;
console.log('顶层声明', marks.length);

const WANT = new Set([
  'Masterdata', 'Masterdata$1', 'characters', 'field_effects', 'quests', 'scenes', 'skills', 'buffs',
  'break_conditions', 'shop_items', 'equipments', 'character_scripts',
  'character_script_priorities', 'break_condition_descriptions', 'global_detail_descriptions',
  'scripts', 'number_effects', 'tutorials', 'touches', 'achievements', 'achievement_types',
  'achievement_grids', 'system_texts', 'welcome_scenes', 'welcome_scripts',
  'Card$1', 'Field', 'Member', 'Buff', 'BuffState', 'TurnResult', 'State',
  'Stack', 'Break$1', 'AdditionalCard', 'SkillFacade',
  'PhaseSetup', 'PhasePreflop', 'PhasePlayerSelect', 'PhasePayAnte', 'PhaseShowdown',
  'PhaseTurnStart', 'PhaseTurnEnd', 'PhaseEnemySelect', 'PhaseEnemySkill', 'PhaseUnstarted',
  'PhaseStateMachine', 'Controller', 'FieldEffect', 'FieldEffectModule',
  'FantasyPoker', 'Evaluation', 'PokerHand$1', 'PokerCard', 'Judge',
  'SoundManager', 'Achievement', 'Savedata', 'Trial', 'Trial$1',
  'InvokeSkill', 'Reflow', 'ForceTurnEnd', 'SendCard', 'DoBreak', 'GameEnd',
  'Furnace', 'Curse2', 'Purify2', 'AdditionalTime', 'PreflopAction', 'PokerShowdown', 'TurnStart',
  'Massive', 'Tornado', 'Change', 'Split', 'Monotone', 'TwoTone', 'Trade', 'SuperSearch',
  'Reconstruct', 'FixLife', 'Revive', 'Flash', 'Flip', 'Duplicate', 'Exhaust', 'Quartet',
  'Countdown', 'Draw', 'Purify', 'Curse', 'Blaze', 'Cutout', 'Reflow',
  'elementSuitForSequence', 'elementSuitForPair', 'elementSuitForSequence2',
  'FieldEffectCharacter2', 'FieldEffectCharacter3', 'FieldEffectCharacter4', 'FieldEffectCharacter5',
  'FieldEffectCharacter6', 'FieldEffectCharacter7', 'FieldEffectCharacter8', 'FieldEffectCharacter9',
  'FieldEffectCharacter51', 'FieldEffectCharacter81', 'FieldEffectCharacter90', 'FieldEffectCharacter91', 'FieldEffectCharacter99',
  'FieldEffectResult', 'FieldEffectModule', 'PokerHand2', 'Firewall', 'Cutout', 'BlazeOptionalCard$1',
  'BigCardBreakCondition', 'BreakCondition', 'CardBreakCondition', 'CardCountAfterSquareBreakCondition', 'CardCountBreakCondition', 'CardWithManaBreakCondition', 'CardWithManaExactBreakCondition', 'CardWithManaOverBreakCondition', 'ComboBreakCondition', 'ComboEveryTimesBreakCondition', 'ComboValueBreakCondition', 'ComboWithoutWakaraseOrKuppukuBreakCondition', 'ContinuousKuppukuBreakCondition', 'ContinuousSquareBreakCondition', 'CountBreakCondition', 'CurseBreakCondition', 'DiffBreakCondition', 'DistanceBreakCondition', 'ExactBreakCondition', 'FirstNotCurseBreakCondition', 'FullElementBreakCondition', 'GetElementBreakCondition', 'HasEmberBreakCondition', 'KuppukuAfterWakaraseBreakCondition', 'MakeEmberBreakCondition', 'MakePokerHandBreakCondition', 'MakePokerHandMemoryBreakCondition', 'MakePokerHandStrongBreakCondition', 'ManaValueBreakCondition', 'NearBreakCondition', 'NotGetElementBreakCondition', 'OnSquareComboValueBreakCondition', 'OverElementBreakCondition', 'PerfectCountBreakCondition', 'PlayerLifeBreakCondition', 'PurifyBreakCondition', 'PurifyMultiBreakCondition', 'SameBreakCondition', 'SquareBreakCondition', 'WakaraseOrKuppukuBreakCondition', 'WinThePokerBreakCondition',
]);

const kept = marks.filter(d => WANT.has(d.name));

let out = '/* 自动生成：Queens v1.4.0 PC bundle 抽取的规则引擎 */\n"use strict";\n';
out += `
var window = (typeof globalThis !== 'undefined') ? globalThis : {};
var document = { createElement:function(){return {style:{},classList:{add:function(){},remove:function(){}},appendChild:function(){},setAttribute:function(){},addEventListener:function(){}};}, addEventListener:function(){}, body:{appendChild:function(){}}, getElementById:function(){return null;}, querySelector:function(){return null;}, querySelectorAll:function(){return [];} };
var localStorage = { getItem:function(){return null;}, setItem:function(){}, removeItem:function(){} };
var XMLHttpRequest = function(){ this.open=function(){}; this.setRequestHeader=function(){}; this.send=function(){}; };
var Howl = function(){ this.play=function(){}; this.stop=function(){}; this.fade=function(){}; };
var Tone = { start:function(){}, now:function(){return 0;} };
var Audio = function(){ this.play=function(){}; };
var Image = function(){};
var navigator = { userAgent:'node' };
var location = { href:'', search:'' };
`;

for (const d of kept) { out += `\n// ===== ${d.name} =====\n`; out += src.slice(d.start, d.end); }
if (config.sha256(out) !== config.engineHash) throw Error('提取结果与已验证的规则版本不匹配。');
if (fs.existsSync(OUT)) {
  if (config.sha256(fs.readFileSync(OUT)) !== config.engineHash) throw Error('本地 judge.js 已改变，未覆盖。');
} else fs.writeFileSync(OUT, out, {flag:'wx'});
console.log('规则文件已就绪 src/judge.js', config.engineHash);
