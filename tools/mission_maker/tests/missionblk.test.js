// node tools/mission_maker/tests/missionblk.test.js
'use strict';
const assert = require('assert');
const M = require('../js/missionblk.js');
const U = require('../js/units.js');

// blk テキストを木にする（このテスト用の簡易パーサ）
function parseBlk(text) {
  const root = { params: [], blocks: [] }, stack = [root];
  for (const raw of text.split(/\r\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const top = stack[stack.length - 1];
    let m;
    if (line === '}') { stack.pop(); assert(stack.length > 0, '閉じかっこが多い'); continue; }
    if ((m = line.match(/^("?[^"{}]+"?)\{\}$/))) { top.blocks.push({ name: m[1], params: [], blocks: [] }); continue; }
    if ((m = line.match(/^("?[^"{}]+"?)\{$/))) { const b = { name: m[1], params: [], blocks: [] }; top.blocks.push(b); stack.push(b); continue; }
    m = line.match(/^([A-Za-z0-9_]+):(t|b|i|r|m|p2)=(.*)$/);
    assert(m, '読めない行: ' + line);
    if (m[2] === 't') assert(/^"[^"]*"$/.test(m[3]), '文字列の引用符: ' + line);
    if (m[2] === 'b') assert(/^(yes|no)$/.test(m[3]), 'bool: ' + line);
    if (m[2] === 'i') assert(/^-?\d+$/.test(m[3]), 'int: ' + line);
    if (m[2] === 'm') assert(/^\[(\[[-0-9.e, ]+\] ?){4}\]$/.test(m[3]), 'matrix: ' + line);
    top.params.push([m[1], m[3]]);
  }
  assert.strictEqual(stack.length, 1, '閉じかっこが足りない');
  return root;
}
const blk = (node, name) => node.blocks.filter((b) => b.name === name);
const param = (node, key) => node.params.filter((p) => p[0] === key).map((p) => p[1]);

const project = {
  level: 'levels/avg_normandy.bin', title: 'テスト "引用"', desc: '説明\n改行', objective: '撃破せよ', timeLimit: 20,
  weather: 'good', environment: 'Day', enemyCannotShoot: true, enemyImmortal: false, defaultY: 50,
  spawnA: { x: 2290, z: 2900, y: 35, heading: 0 },
  enemies: [
    { x: 2290, z: 3700, y: -3, heading: 180, unit: 'germ_pzkpfw_VI_ausf_h1_tiger' },
    { x: 2350, z: 3650, heading: 200, unit: 'us_m4a1_sherman' },
  ],
};

// 検証
assert.deepStrictEqual(M.validate(project).errors, []);
assert(M.validate({ ...project, spawnA: null }).errors.length === 1);
assert(M.validate({ ...project, level: 'normandy' }).errors.length === 1);
assert(M.validate({ ...project, enemies: [{ x: 0, z: 0, heading: 0, unit: 'bad name' }] }).errors.length === 1);

const text = M.build(project);
const t = parseBlk(text);
assert(text.length < 512 * 1024, 'Wiki の上限 512 KB');

const ms = blk(t, 'mission_settings')[0];
assert.strictEqual(param(blk(ms, 'player')[0], 'wing').length, M.TEAM_SLOTS);
assert.strictEqual(param(blk(ms, 'player_teamB')[0], 'army')[0], '2');
const mission = blk(ms, 'mission')[0];
assert.strictEqual(param(mission, 'level')[0], '"levels/avg_normandy.bin"');
assert.strictEqual(param(mission, 'locName')[0], `"テスト '引用'"`);
assert.strictEqual(param(mission, 'locDesc')[0], '"説明 改行"');
assert.strictEqual(param(mission, 'timeLimit')[0], '20');
assert.strictEqual(param(mission, 'remapAiTankModels')[0], 'no');
assert.strictEqual(blk(t, 'imports')[0].blocks.length + blk(t, 'imports')[0].params.length, 0, 'MP ミッションは import 不可');

// スポーン: 両チームとも全エリアを missionMarkAsRespawnPoint に入れる
const init = blk(blk(t, 'triggers')[0], 'mm_init')[0];
const marks = blk(blk(init, 'actions')[0], 'missionMarkAsRespawnPoint');
assert.strictEqual(marks.length, 2);
const areas = blk(t, 'areas')[0];
for (const mk of marks) for (const tg of param(mk, 'target')) assert(blk(areas, tg.slice(1, -1)).length === 1, 'エリアがない: ' + tg);
assert.strictEqual(areas.blocks.length, M.SPAWN_AREAS * 2);

// 敵ユニット
const units = blk(t, 'units')[0];
const tanks = blk(units, 'tankModels');
assert.strictEqual(tanks.length, 2);
assert.strictEqual(param(tanks[0], 'unit_class')[0], '"germ_pzkpfw_VI_ausf_h1_tiger"');
assert.strictEqual(param(blk(tanks[0], 'props')[0], 'army')[0], '2');
// 1両目は南向き（180°）: 前方 = (0,0,-1)、位置の Y は個別指定 -3
assert.strictEqual(param(tanks[0], 'tm')[0], '[[0, 0, -1] [0, 1, 0] [1, 0, 0] [2290, -3, 3700]]');
// 2両目は Y 未指定 → 既定の高さ
assert(/\[2350, 50, 3650\]\]$/.test(param(tanks[1], 'tm')[0]));
assert.strictEqual(blk(units, 'armada').length, M.TEAM_SLOTS * 2);
const squad = blk(units, 'squad')[0];
assert.deepStrictEqual(param(blk(squad, 'props')[0], 'squad_members'), ['"mm_enemy_01"', '"mm_enemy_02"']);
const propsTrig = blk(blk(t, 'triggers')[0], 'mm_enemy_props')[0];
const usp = blk(blk(propsTrig, 'actions')[0], 'unitSetProperties')[0];
assert.deepStrictEqual(param(usp, 'cannotShoot'), ['yes']);
assert.deepStrictEqual(param(usp, 'isImmortal'), []);

// 向きの行列は、実在の配布ミッションと同じ並び（2行目=上、3行目=前方を Y 軸まわりに回したもの）
const m = M.tm(Math.atan2(-0.848408, 0.529343) * 180 / Math.PI, [0, 0, 0]);
assert.strictEqual(m, '[[-0.848, 0, 0.529] [0, 1, 0] [-0.529, 0, -0.848] [0, 0, 0]]');

// 向き計算
assert.strictEqual(Math.round(M.headingTo({ x: 0, z: 0 }, { x: 0, z: 10 })), 0);
assert.strictEqual(Math.round(M.headingTo({ x: 0, z: 0 }, { x: 10, z: 0 })), 90);
assert.strictEqual(Math.round(M.headingTo({ x: 0, z: 0 }, { x: 0, z: -10 })), 180);

// 敵チームのスポーン自動配置: 敵の奥、自分の方を向く
const b = M.autoSpawnB(project);
assert(b.z > 3700 && Math.abs(b.heading - 180) < 10);

// 敵なしで「撃たない」をオンにしても、空の squad を参照するトリガーは作らない
assert(!/mm_enemy_props/.test(M.build({ ...project, enemies: [] })));

// units.csv
const csv = '﻿"<ID|readonly|noverify>";"<English>";"<Japanese>"\n' +
  '"us_m4a1_sherman_shop";"M4A1";"M4A1"\n"us_m4a1_sherman_0";"Medium Tank M4A1";"中戦車 M4A1\\tシャーマン"\n' +
  '"tracked_vehicles/us_m4a1_0";"x";"x"\n"germ_tiger_shop";"Tiger";""\n"some_other_key";"a";"b"\n';
const list = U.parseUnitsCsv(csv);
assert.deepStrictEqual(list, [
  { id: 'germ_tiger', name: 'Tiger', full: '' },
  { id: 'us_m4a1_sherman', name: 'M4A1', full: '中戦車 M4A1 シャーマン' },
]);
assert.deepStrictEqual(U.parseCsv('"a;b";"c""d"\r\ne;f'), [['a;b', 'c"d'], ['e', 'f']]);

console.log('ok');
