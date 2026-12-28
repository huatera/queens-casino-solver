'use strict';
const {parseArgs} = require('node:util');
const fs = require('node:fs');
const path = require('node:path');

function integer(value, label, max=0xffffffff) {
  const n = Number(value);
  if (!Number.isInteger(n) || n<1 || n>max) throw Error(`${label} 应为 1 到 ${max} 的整数。`);
  return n;
}
function main() {
  const {values:o,positionals} = parseArgs({allowPositionals:true,options:{
    list:{type:'boolean'},'gear-list':{type:'boolean'},all:{type:'boolean'},save:{type:'boolean'},
    trace:{type:'boolean'},gear:{type:'string'},seed:{type:'string'},attempts:{type:'string'},
    rate:{type:'string'},life:{type:'string'},budget:{type:'string'}
  }});
  if (!o.list && !o['gear-list'] && !o.all && !positionals.length) {
    console.log('node src/cli.js 1-1 [--seed 1] [--gear 交易,单色调,种子,延迟] [--rate 3 | --attempts 3]');
    console.log('node src/cli.js --list | --gear-list | --all [--save]');
    return;
  }
  const catalog = require('./catalog');
  if (o.list) {
    for (const s of catalog.stages) console.log(`${s.label}  ${s.name}  ${s.who}${s.poker?'  [筹码局]':''}`);
    return;
  }
  if (o['gear-list']) {
    for (const s of catalog.items) console.log(catalog.skillName(s.id),s.is_instant?'开局生效':`${s.cost} MP`);
    return;
  }
  if (o.all && positionals.length || !o.all && positionals.length!==1) throw Error('请指定一组关名或使用 --all。');
  if (o.rate && o.attempts) throw Error('--rate 和 --attempts 只能选一个。');
  const stages = o.all ? catalog.stages : positionals[0].split(/[,，]/).map(catalog.quest);
  const skills = catalog.loadout(o.gear);
  const count = integer(o.rate ?? o.attempts ?? 1, '局数',1000);
  const start = integer(o.seed ?? 1,'种子',0x100000000-count);
  const budget = integer(o.budget ?? 30000, '扩展预算');
  const life = integer(o.life ?? 110,'初始生命');
  const {simulate} = require('./simulate');
  const trace = o.trace ? ({turn,action,expanded})=>{
    const target = action.target ? ` 手牌第 ${action.target.idx+1} 张` : '';
    const label = action.kind==='play' ? `出第 ${action.idx+1} 张 ${action.key}` :
      action.id ? catalog.skillName(action.id)+target : action.kind==='call' ? '跟注' : '结束回合';
    console.log(`  T${turn} ${label} (${expanded})`);
  } : undefined;
  const file = path.join(__dirname,'..','data',`run-${Date.now()}.jsonl`);
  if (o.save) {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'',{flag:'wx'});
    console.log(file);
  }
  console.log(skills.map(catalog.skillName).join('、'), `初始生命 ${life}，每局最多扩展 ${budget} 次`);
  const rows=[];
  for (const stage of stages) {
    for (let i=0;i<count;i++) {
      const row=simulate(stage,{seed:start+i,skills,life,budget,trace});
      if (o.save) fs.appendFileSync(file,JSON.stringify(row)+'\n');
      rows.push(row);
      const health = row.chips ? `筹码 ${row.chips.join('/')}` : `生命 ${row.hp}`;
      console.log(`${row.stage} ${row.name} #${row.seed} ${row.result} T${row.turn} ${health} ${row.actions} 步 ${row.expanded} 次扩展 ${row.ms} ms`);
      if (row.result==='INVALID' || row.result==='STALLED') process.exitCode=1;
      if (!o.rate && row.result!=='LOSE') break;
    }
  }
  const wins=rows.filter(g=>g.result==='WIN').length, losses=rows.filter(g=>g.result==='LOSE').length;
  console.log(`合计 ${rows.length} 局，${wins} 胜，${losses} 负，${rows.length-wins-losses} 局未判定。`);
  if (o.rate) console.log(`全部已运行对局中获胜 ${(100*wins/rows.length).toFixed(2)}%`);
}
try { main(); } catch (e) { console.error(e.message); process.exitCode=1; }
