'use strict';

const games = require('./seeded.json');
const live = require('./live-history.json');
const stages = Object.groupBy(games, g => g.stage);
const result = {WIN: '胜', LOSE: '负', EXPANSION_LIMIT: '扩展超限（未判定）'};

function main(args) {
  if (args.length !== 1) throw Error('用法：node results/stage.js 4-1 | 初阵 | --list');
  const key = args[0].trim();
  if (key === '--list') {
    for (const [first] of Object.values(stages)) console.log(`${first.stage}  ${first.name}`);
    return;
  }
  const first = games.find(g => g.stage === key || g.name === key);
  if (!first) throw Error(`未找到关卡 ${key}，运行 node results/stage.js --list 查看全部关卡。`);
  const rows = stages[first.stage];
  const wins = rows.filter(g => g.result === 'WIN').length;
  console.log(`${first.stage} · ${first.name}｜一代离线记录：${rows.length} 局 ${wins} 胜`);
  console.log(`${first.equipment.join('、')}；每局扩展上限 ${first.budget}`);
  for (const g of rows) {
    const end = g.chips ? `筹码 ${g.chips.join('/')}` : `生命 ${g.hp}`;
    console.log(`种子 ${g.seed}：${result[g.result]}，第 ${g.turn} 回合，${end}，${g.actions} 步，` +
      `${g.expanded} 次扩展，用时 ${g.ms} ms，CPU ${g.cpuMs} ms`);
  }
  const history = live.filter(g => g.stage === first.stage);
  if (history.length) {
    const won = history.filter(g => g.result === 'WIN').length;
    console.log(`旧版实机另计：${won} 胜 ${history.length - won} 负，非本版实机测试。`);
  }
}

try { main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
