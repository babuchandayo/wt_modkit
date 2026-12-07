// マルチプレイ用ユーザーミッション（.blk テキスト）を組み立てる。
// 書式は公式 Wiki「Multiplayer mission creation」と、実在の配布ミッションの .blk を手本にしている。
// ブラウザでも node でも動く（DOM を使わない）。
(function (root) {
  'use strict';

  const TEAM_SLOTS = 16;      // Wiki の推奨は 1チーム 16
  const SPAWN_AREAS = 10;     // Wiki: 1チームにつき 10 個以上のスポーンエリア
  const SPAWN_GAP = 8;        // スポーンエリアどうしの間隔 (m)
  const SPAWN_RADIUS = 3;     // スポーンエリア（Sphere）の半径 (m)

  const pad2 = (n) => String(n).padStart(2, '0');
  const num = (v) => {
    const r = Math.round(Number(v) * 1000) / 1000;
    return Object.is(r, -0) ? '0' : String(r);
  };
  // blk の文字列に " と改行は入れられないので置き換える
  const str = (s) => String(s ?? '').replace(/"/g, "'").replace(/[\r\n]+/g, ' ');
  const bool = (b) => (b ? 'yes' : 'no');

  // 向き（度）: 0 = 北（+Z）、90 = 東（+X）。前方を tm の1行目に置く
  function headingAxes(deg) {
    const r = (Number(deg) || 0) * Math.PI / 180;
    const fx = Math.sin(r), fz = Math.cos(r);
    return { f: [fx, 0, fz], s: [-fz, 0, fx] };
  }

  function tm(deg, pos, scale = 1) {
    const { f, s } = headingAxes(deg);
    const row = (v, k) => `[${num(v[0] * k)}, ${num(v[1] * k)}, ${num(v[2] * k)}]`;
    return `[${row(f, scale)} ${row([0, 1, 0], scale)} ${row(s, scale)} [${num(pos[0])}, ${num(pos[1])}, ${num(pos[2])}]]`;
  }

  // スポーン地点の左右に一列に並べる
  function spawnPositions(sp) {
    const { s } = headingAxes(sp.heading);
    const out = [];
    for (let i = 0; i < SPAWN_AREAS; i++) {
      const k = (i - (SPAWN_AREAS - 1) / 2) * SPAWN_GAP;
      out.push([sp.x + s[0] * k, sp.y, sp.z + s[2] * k]);
    }
    return out;
  }

  function validate(p) {
    const errors = [], warnings = [];
    if (!p.level || !/^levels\/.+\.bin$/.test(p.level)) errors.push('マップ（levels/〜.bin）を指定してください');
    if (!p.spawnA) errors.push('自分のチームのスポーン地点を置いてください');
    if (!p.enemies || !p.enemies.length) warnings.push('敵が1両もありません');
    (p.enemies || []).forEach((e, i) => {
      if (!e.unit || !/^[A-Za-z0-9_]+$/.test(e.unit)) errors.push(`敵 ${i + 1}: 車両名（unit_class）が空か、使えない文字を含みます`);
    });
    if ((p.enemies || []).length > 100) warnings.push('敵が 100 両を超えています（Wiki の推奨は 100 まで）');
    return { errors, warnings };
  }

  function build(p) {
    const L = [];
    const w = (s = '') => L.push(s);
    const enemies = p.enemies || [];
    const spawnA = p.spawnA;
    const spawnB = p.spawnB || autoSpawnB(p);
    const defY = Number(p.defaultY) || 0;
    const y = (o) => (o && Number.isFinite(o.y) ? o.y : defY);

    w('selected_tag:t=""');
    w('bin_dump_file:t=""');
    w();
    w('mission_settings{');
    for (const [blk, army, t] of [['player', 1, 't1'], ['player_teamB', 2, 't2']]) {
      w(`  ${blk}{`);
      w(`    army:i=${army}`);
      for (let i = 1; i <= TEAM_SLOTS; i++) w(`    wing:t="${t}_player${pad2(i)}"`);
      w('  }');
      w();
    }
    w('  mission{');
    w(`    level:t="${str(p.level)}"`);
    w('    type:t="domination"');
    w(`    environment:t="${str(p.environment || 'Day')}"`);
    w(`    weather:t="${str(p.weather || 'good')}"`);
    w(`    locName:t="${str(p.title || 'Target practice')}"`);
    w(`    locDesc:t="${str(p.desc || '')}"`);
    w('    scoreLimit:i=10000');
    w(`    timeLimit:i=${Math.max(1, Math.round(Number(p.timeLimit) || 30))}`);
    w('    deathPenaltyMul:r=0');
    w('    isLimitedFuel:b=no');
    w('    isLimitedAmmo:b=no');
    w('    isBotsAllowed:b=no');
    w('    allowEmptyTeams:b=yes');
    // 公式ミッションの remapAiTankModels はAI戦車をランクに合わせて差し替える設定。指定した車両のまま出すため切る
    w('    remapAiTankModels:b=no');
    w('    restoreType:t="attempts"');
    w('    optionalTakeOff:b=no');
    w();
    w('    allowedUnitTypes{');
    w('      isAirplanesAllowed:b=no');
    w('      isTanksAllowed:b=yes');
    w('      isShipsAllowed:b=no');
    w('      isHelicoptersAllowed:b=no');
    w('    }');
    w('  }');
    w('}');
    w();
    w('imports{}');

    // ---- triggers
    w('triggers{');
    w('  isCategory:b=yes');
    w('  is_enabled:b=yes');
    w();
    w('  mm_init{');
    w('    is_enabled:b=yes');
    w('    comments:t=""');
    w();
    w('    props{');
    w('      actionsType:t="PERFORM_ONE_BY_ONE"');
    w('      conditionsType:t="ALL"');
    w('      enableAfterComplete:b=no');
    w('    }');
    w();
    w('    events{');
    w('      initMission{}');
    w('    }');
    w();
    w('    conditions{}');
    w('    actions{');
    for (const [t, team] of [['t1', 'A'], ['t2', 'B']]) {
      w('      missionMarkAsRespawnPoint{');
      w('        loc_name:t="Start"');
      w('        spawnEffect:b=no');
      w('        radius:r=-1');
      for (let i = 1; i <= SPAWN_AREAS; i++) w(`        target:t="${t}_spawnarea_${pad2(i)}"`);
      w(`        team:t="${team}"`);
      for (const k of ['isStrictSpawn', 'resetStrictSpawnIndex', 'isAirfield', 'isUnit', 'forceCreate', 'useExisting',
        'ignoreTeamsOnReuse', 'isIndividual', 'onlyOnePlayerPerSpawnPoint', 'removeAreas', 'replaceAreas', 'canSpawnOnNeutral']) {
        w(`        ${k}:b=no`);
      }
      w('        showOnMap:b=yes');
      w();
      w('        tags{');
      w('          tank:b=yes');
      w('        }');
      w('      }');
      w();
    }
    w('    }');
    w();
    w('    else_actions{}');
    w('  }');

    if (enemies.length && (p.enemyCannotShoot || p.enemyImmortal)) {
      // 配布ミッションと同じく 1 秒ごとにかけ直す
      w();
      w('  mm_enemy_props{');
      w('    is_enabled:b=yes');
      w('    comments:t=""');
      w();
      w('    props{');
      w('      actionsType:t="PERFORM_ONE_BY_ONE"');
      w('      conditionsType:t="ALL"');
      w('      enableAfterComplete:b=yes');
      w('    }');
      w();
      w('    events{');
      w('      periodicEvent{');
      w('        time:r=1');
      w('      }');
      w('    }');
      w();
      w('    conditions{}');
      w('    actions{');
      w('      unitSetProperties{');
      w('        object:t="mm_enemy_squad"');
      if (p.enemyCannotShoot) w('        cannotShoot:b=yes');
      if (p.enemyImmortal) w('        isImmortal:b=yes');
      w('      }');
      w('    }');
      w();
      w('    else_actions{}');
      w('  }');
    }
    w('}');
    w();

    // ---- objectives（説明文を画面に出すだけ）
    w('mission_objectives{');
    w('  isCategory:b=yes');
    w('  is_enabled:b=yes');
    if (p.objective) {
      w();
      w(`  "${str(p.objective)}"{`);
      w('    is_enabled:b=yes');
      w('    comments:t=""');
      w('    type:t="abstractMissionObjective"');
      w();
      w('    props{');
      w('      isPrimary:b=yes');
      w('      timeLimit:i=999999');
      w('      team:t="Both"');
      w('    }');
      w();
      w('    onSuccess{}');
      w('    onFailed{}');
      w('  }');
    }
    w('}');
    w();
    w('variables{}');
    w('dialogs{}');
    w('airfields{}');
    w('effects{}');

    // ---- units
    w('units{');
    const common = () => {
      w('    objLayer:i=1');
      w('    closed_waypoints:b=no');
      w('    isShipSpline:b=no');
      w('    shipTurnRadius:r=100');
      w('    weapons:t=""');
      for (let i = 0; i < 4; i++) w(`    bullets${i}:t=""`);
      for (let i = 0; i < 4; i++) w(`    bulletsCount${i}:i=0`);
      w('    crewSkillK:r=0');
      w('    applyAllMods:b=no');
      w();
    };
    for (const [t, army, sp] of [['t1', 1, spawnA], ['t2', 2, spawnB]]) {
      for (let i = 1; i <= TEAM_SLOTS; i++) {
        w('  armada{');
        w(`    name:t="${t}_player${pad2(i)}"`);
        w(`    tm:m=${tm(sp.heading, [sp.x, y(sp) + 2, sp.z])}`);
        w('    unit_class:t="dummy_plane"');
        common();
        w('    props{');
        w(`      army:i=${army}`);
        w('      count:i=1');
        w('    }');
        w();
        w('    way{}');
        w('  }');
        w();
      }
    }
    enemies.forEach((e, i) => {
      w('  tankModels{');
      w(`    name:t="mm_enemy_${pad2(i + 1)}"`);
      w(`    tm:m=${tm(e.heading, [e.x, y(e), e.z])}`);
      w(`    unit_class:t="${str(e.unit)}"`);
      common();
      w('    props{');
      w('      army:i=2');
      w('      count:i=1');
      w('      formation_type:t="rows"');
      w('      formation_div:i=3');
      w('      formation_step:p2=2.5, 2');
      w('      formation_noise:p2=0.1, 0.1');
      w('    }');
      w();
      w('    way{}');
      w('  }');
      w();
    });
    if (enemies.length) {
      const c = centroid(enemies);
      w('  squad{');
      w('    name:t="mm_enemy_squad"');
      w(`    tm:m=[[1, 0, 0] [0, 1, 0] [0, 0, 1] [${num(c.x)}, ${num(defY)}, ${num(c.z)}]]`);
      w();
      w('    props{');
      enemies.forEach((e, i) => w(`      squad_members:t="mm_enemy_${pad2(i + 1)}"`));
      w('    }');
      w('  }');
    }
    w('}');
    w();

    // ---- areas
    w('areas{');
    for (const [t, sp] of [['t1', spawnA], ['t2', spawnB]]) {
      spawnPositions({ ...sp, y: y(sp) }).forEach((pos, i) => {
        w(`  ${t}_spawnarea_${pad2(i + 1)}{`);
        w('    type:t="Sphere"');
        w(`    tm:m=${tm(sp.heading, pos, SPAWN_RADIUS)}`);
        w('    objLayer:i=0');
        w();
        w('    props{}');
        w('  }');
        w();
      });
    }
    w('}');
    w();
    w('objLayers{');
    for (let i = 0; i < 2; i++) {
      w('  layer{');
      w('    enabled:b=yes');
      w('  }');
      w();
    }
    w('}');
    w();
    w('wayPoints{}');
    return L.join('\r\n') + '\r\n';
  }

  function centroid(list) {
    let x = 0, z = 0;
    for (const e of list) { x += e.x; z += e.z; }
    return { x: x / list.length, z: z / list.length };
  }

  // 敵チームのスポーンを置いていないとき: 敵の群れの後ろ（自分のスポーンから見て反対側）150 m
  function autoSpawnB(p) {
    const a = p.spawnA;
    if (!p.enemies || !p.enemies.length) return { x: a.x, z: a.z + 300, y: a.y, heading: 180 };
    const c = centroid(p.enemies);
    let dx = c.x - a.x, dz = c.z - a.z;
    const d = Math.hypot(dx, dz) || 1;
    dx /= d; dz /= d;
    const heading = (Math.atan2(-dx, -dz) * 180 / Math.PI + 360) % 360;
    return { x: c.x + dx * 150, z: c.z + dz * 150, y: undefined, heading };
  }

  // 向きを target の方へ（度）
  function headingTo(from, to) {
    return (Math.atan2(to.x - from.x, to.z - from.z) * 180 / Math.PI + 360) % 360;
  }

  const api = { build, validate, headingTo, autoSpawnB, tm, spawnPositions, SPAWN_AREAS, TEAM_SLOTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MissionBlk = api;
})(typeof window !== 'undefined' ? window : globalThis);
