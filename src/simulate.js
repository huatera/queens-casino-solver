'use strict';
const {X} = require('./solver6_base');
const {observe,dispatch} = require('./view');
const {randomStream,usingRandom,decide} = require('./policy');
const {loadout,skillName} = require('./catalog');
const {sha256} = require('./config');

// Suppress offline storage and achievement presentation. Controller owns all game outcomes.
X.Savedata.prototype.get = () => ({});
X.Savedata.hardSkillStatus = () => false;
function setup(id, skills, life) {
  const state = new X.State(id,skills.slice(),life);
  state.achievement.judge = () => {};
  const controller = new X.Controller(state);
  controller.setup();
  return {state,controller};
}

// Match the renderer's phase ordering, omitting animation delays. Showdown has
// a final settlement tick after the last tick that requests a continuation.
function advance(state, controller) {
  const pm = new X.PhaseStateMachine().getPhaseModule(state.phase);
  if (!pm || pm.manualProceed?.()) throw Error(`Unexpected automatic phase ${state.phase}`);
  if (pm.needsContinue?.(state,1)) {
    for (let tick=1; ;tick++) {
      if (tick>16) throw Error(`Unexpected tick count in ${state.phase}`);
      pm.continue(state,controller,tick);
      if (state.isGameEnd()) return;
      if (!pm.needsContinue(state,tick)) break;
    }
  }
  controller.nextPhase();
}

function simulate(stage,{seed=1,skills=loadout(),life=110,budget=30000,trace}={}) {
  const begin = performance.now();
  const usage = process.cpuUsage();
  return usingRandom(randomStream(seed), () => {
    const {state,controller} = setup(stage.id,skills,life);
    let actions = 0, expanded = 0, opening, result = 'LIMIT', last;
    for (let i=0;i<5000 && !state.isGameEnd() && actions<600 && state.turn<=40;i++) {
      if (!['player_select','preflop'].includes(state.phase)) {
        advance(state,controller);
        continue;
      }
      const view = observe(state);
      const signature = JSON.stringify(view);
      opening ??= sha256(signature);
      if (signature === last) { result = 'STALLED'; break; }
      last = signature;
      const rec = decide(view,budget-expanded);
      expanded += rec.expanded;
      if (rec.limit) { result = 'EXPANSION_LIMIT'; break; }
      const cmd = rec.command;
      if (cmd.kind==='skill' || cmd.kind==='fe') {
        const target = cmd.target ? state.player.hand.cards[cmd.target.idx]?.id : undefined;
        if (!new X.SkillFacade().canInvoke(state,state.player,cmd.id,target) ||
            (cmd.kind==='fe' && state.fieldEffect.restActivateCount(state)<1)) {
          result='INVALID'; break;
        }
      }
      dispatch(state,controller,cmd,view,observe);
      actions++;
      trace?.({turn:view.turn,action:cmd,expanded:rec.expanded});
    }
    if (state.isGameEnd()) result = state.isWin() ? 'WIN' : 'LOSE';
    const cpu = process.cpuUsage(usage);
    return {stage:stage.label,name:stage.name,seed,equipment:skills.map(skillName),life,budget,opening,result,
      turn:state.turn,hp:state.player.breakConditions[0]?.remainCount ?? null,
      ...(stage.poker ? {chips:[state.fieldEffect.internalState.player,state.fieldEffect.internalState.enemy]} : {}),
      actions,expanded,ms:Math.round(performance.now()-begin),cpuMs:(cpu.user+cpu.system)/1000};
  });
}
module.exports = {simulate,setup,advance};
