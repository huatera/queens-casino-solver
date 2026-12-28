'use strict';
const {md} = require('./solver6_base');
const name = row => row['name-zh-cn'] || row.name;
const stages = md.getAll('quests').map(q => {
  const who = name(md.get('characters',q.character_id));
  const prefix = q.character_id >= 90 ? who : String(q.character_id);
  return {id:q.id, label:`${prefix}-${q.order}`, name:name(q), who, poker:q.field_effect_id===51};
});
const items = md.getAll('equipments').filter(e => e.effect_key1 === 'skill')
  .map(e => md.get('skills',e.effect_value1)).filter(s => !s.is_super && !s.is_h && !s.is_transparent_cloth);
function quest(text) {
  const result = stages.find(s => [s.label,s.name,String(s.id)].includes(text.trim()));
  if (!result) throw Error(`找不到关卡 ${text}，请用 npm run list 查看关名。`);
  return result;
}
function loadout(text='交易,单色调,种子,延迟') {
  const skills = text.split(/[,，、]/).map(s=>s.trim()).map(label => {
    const skill = items.find(s => name(s)===label);
    if (!skill) throw Error(`无法选择 ${label}，请用 node src/cli.js --gear-list 查看可用装备。`);
    return skill.id;
  });
  if (skills.length !== 4 || new Set(skills).size !== 4) throw Error('需要四件不同的普通装备。');
  return skills;
}
const skillName = id => name(md.get('skills',id));
module.exports = {stages,quest,items,loadout,skillName};
