'use strict';
const {setTimeout:wait} = require('node:timers/promises');
const {CDP} = require('./cdp');
const {observe,dispatch} = require('./view');
const {decide} = require('./policy');
const {quest,skillName,items} = require('./catalog');

// Only act on the game component currently mounted on the screen. The game itself
// advances enemy turns, UI transitions, timeouts and settlement.
function request(read, apply, expected, command) {
  if (window.__qsAuto) throw Error('检测到旧版自动操作脚本，请勿同时运行两份助手。');
  const state = window.state, ctrl = window.controller;
  if (!state || !ctrl || ctrl.state !== state) throw Error('请先手动开始一局。');
  const seen = new Set();
  function bound(node) {
    if (!node || typeof node !== 'object' || seen.has(node)) return false;
    seen.add(node);
    if (Array.isArray(node)) return node.some(bound);
    const inst = node.component;
    const proxy = inst?.proxy;
    if (proxy?.state === state && proxy.controller === ctrl) return true;
    return bound(inst?.subTree) || bound(node.children) || bound(node.suspense?.activeBranch);
  }
  if (!bound(document.querySelector('#window')?._vnode)) throw Error('找不到当前界面绑定的对局。');
  if (!state.quest || ['unstarted','setup'].includes(state.phase)) throw Error('请等待开局发牌。');
  if (command) {
    if (state.phase === 'preflop') throw Error('请手动决定扑克下注。');
    if (command.kind === 'fe' && state.fieldEffect.restActivateCount(state)<1) throw Error('场景技能次数不足。');
    apply(state,ctrl,command,expected,read);
    return true;
  }
  if (state.isGameEnd()) return {questId:state.questId,gameResult:state.isWin()?'WIN':'LOSE',turn:state.turn};
  if (state.phase!=='player_select' || state.isInputLocked || state.isInAnimation) {
    return {questId:state.questId,phase:state.phase,waiting:true,turn:state.turn};
  }
  return read(state);
}
function expression(expected=null,command=null) {
  return `(${request})(${observe},${dispatch},${JSON.stringify(expected)},${JSON.stringify(command)})`;
}
function describe(cmd) {
  if (cmd.kind==='play') return `出手牌第 ${cmd.idx+1} 张 ${cmd.key}`;
  if (cmd.kind==='endTurn') return '结束回合';
  return skillName(cmd.id) + (cmd.target ? `，目标为手牌第 ${cmd.target.idx+1} 张` : '');
}

async function run(client, mode) {
  const deadline=Date.now()+20*60*1000;
  let id, last, steps=0, expanded=0;
  while (Date.now()<deadline && steps<600) {
    const view = await client.evaluate(expression());
    id ??= view.questId;
    if (view.questId !== id) throw Error('关卡已经改变。');
    const stage = quest(String(id));
    if (view.gameResult) { console.log(stage.name,view.gameResult,`T${view.turn}`); return; }
    if (mode==='observe') { console.log(JSON.stringify(view,null,2)); return; }
    if (view.phase==='preflop') throw Error('请手动决定扑克下注。');
    if (view.waiting) {
      if (mode!=='auto') throw Error('请等待玩家可操作阶段。');
      await wait(300);
      continue;
    }
    if (view.playerSkills.some(sid=>!items.some(s=>s.id===sid))) throw Error('本入口仅支持普通装备。');
    const fingerprint=JSON.stringify(view);
    if (last===fingerprint) throw Error('上一步后局面未变化，已停止。');
    const rec=decide(view,30000-expanded);
    if (rec.limit) throw Error('已达到 30,000 次扩展。');
    expanded+=rec.expanded;
    console.log(stage.label,stage.name,`T${view.turn}`,describe(rec.command));
    if (mode==='advise') return;
    await client.evaluate(expression(view,rec.command));
    if (mode==='step') return;
    last=fingerprint;
    steps++;
    await wait(400);
  }
  throw Error('已达到时间或动作上限。');
}
async function main() {
  const mode=process.argv[2] ?? 'advise';
  if (!['observe','advise','step','auto'].includes(mode) || process.argv.length>3) {
    throw Error('node src/live.js [observe | advise | step | auto]');
  }
  const client = await CDP.connect();
  try { await run(client,mode); } finally { client.close(); }
}
if (require.main === module) main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={expression,run};
