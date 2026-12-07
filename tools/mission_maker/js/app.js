// 敵配置ミッション作成の画面。読み込んだファイルはブラウザの中だけで扱い、どこにも送信しない。
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const canvas = $('map'), ctx = canvas.getContext('2d'), vp = $('viewport');

  // ---- 状態
  const P = { spawnA: null, spawnB: null, enemies: [] }; // 位置は x, z（m）、heading（度）、y（任意の上書き）
  let bg = null;          // { kind: 'hm', hm, img(canvas), x0, z0, x1, z1 } | { kind: 'img', img }
  let units = [], unitMap = new Map();
  let mode = 'enemy', sel = null; // sel: { kind: 'enemy', i } | { kind: 'spawnA' } | { kind: 'spawnB' }
  const view = { cx: 2285, cz: 3380, s: 0.5 };   // 中心のワールド座標と 1m あたりの px

  // ---- 座標
  const W = () => canvas.width / devicePixelRatio, H = () => canvas.height / devicePixelRatio;
  const toScreen = (x, z) => [(x - view.cx) * view.s + W() / 2, (view.cz - z) * view.s + H() / 2];
  const toWorld = (sx, sy) => [(sx - W() / 2) / view.s + view.cx, view.cz - (sy - H() / 2) / view.s];
  const numv = (id) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : undefined; };

  function imgBounds() {
    if (!bg) return null;
    if (bg.kind === 'hm') return { x0: bg.x0, x1: bg.x1, z0: bg.z0, z1: bg.z1 };
    const b = { x0: numv('imgX0'), x1: numv('imgX1'), z0: numv('imgZ0'), z1: numv('imgZ1') };
    return [b.x0, b.x1, b.z0, b.z1].every(Number.isFinite) ? b : null;
  }
  function areaBounds() {
    const b = { x0: numv('areaX0'), x1: numv('areaX1'), z0: numv('areaZ0'), z1: numv('areaZ1') };
    return [b.x0, b.x1, b.z0, b.z1].every(Number.isFinite) && b.x1 > b.x0 && b.z1 > b.z0 ? b : null;
  }

  // 高さデータから地面の高さ（双線形補間）。なければ undefined
  function groundAt(x, z) {
    if (!bg || bg.kind !== 'hm') return undefined;
    const { hm } = bg;
    const fx = (x - hm.ox) / hm.cell, fy = (z - hm.oz) / hm.cell;
    if (fx < 0 || fy < 0 || fx > hm.w - 1 || fy > hm.h - 1) return undefined;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(x0 + 1, hm.w - 1), y1 = Math.min(y0 + 1, hm.h - 1);
    const tx = fx - x0, ty = fy - y0, v = hm.values;
    const a = v[y0 * hm.w + x0], b = v[y0 * hm.w + x1], c = v[y1 * hm.w + x0], d = v[y1 * hm.w + x1];
    const n = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    return hm.offset + hm.scale * n;
  }
  const yOf = (o) => (Number.isFinite(o.y) ? o.y : groundAt(o.x, o.z));

  // ---- 背景の読み込み
  async function loadBackground(files) {
    const png = files.find((f) => /\.png$/i.test(f.name));
    const json = files.find((f) => /\.json$/i.test(f.name));
    const other = files.find((f) => /\.(jpe?g|webp|img)$/i.test(f.name));
    const jsonObj = json ? JSON.parse(await json.text()) : null;
    if (jsonObj && Array.isArray(jsonObj.map_min) && Array.isArray(jsonObj.map_max)) {
      // ゲームのローカルAPI（127.0.0.1:8111）の /map_info.json。/map.img と組み合わせる
      applyMapInfo(jsonObj);
      return (png || other) ? loadImage(png || other, true) : (fit(imgBounds() || areaBounds()), refreshAll());
    }
    if (png && json) {
      const meta = Heightmap.parseWtUnpackJson(JSON.stringify(jsonObj));
      const d = await Heightmap.decodePng(await png.arrayBuffer());
      const hm = { w: d.width, h: d.height, values: d.values, offset: meta.offset, scale: meta.scale,
        cell: meta.cellSize || 1, ox: meta.origin[0], oz: meta.origin[1] };
      bg = { kind: 'hm', hm, img: renderRelief(hm), x0: hm.ox, z0: hm.oz, x1: hm.ox + hm.w * hm.cell, z1: hm.oz + hm.h * hm.cell };
      $('imgBounds').hidden = true;
      info(`高さデータ ${hm.w}×${hm.h}、1マス ${hm.cell} m、${meta.offset.toFixed(1)}〜${(meta.offset + meta.scale).toFixed(1)} m`);
    } else if (png || other) {
      return loadImage(png || other, false);
    } else throw new Error('PNG（＋同名 JSON）か画像を選んでください');
    $('drop').hidden = true;
    fit(imgBounds());
    refreshAll();
  }

  async function loadImage(f, fromMapInfo) {
    const img = await new Promise((res, rej) => {
      const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('画像が読めません'));
      im.src = URL.createObjectURL(f);
    });
    bg = { kind: 'img', img };
    $('imgBounds').hidden = false;
    // 範囲が空なら戦闘区域の値を入れておく（戦闘区域だけを切り抜いた画像を想定）
    const a = areaBounds();
    if (!fromMapInfo && a && !imgBounds()) { $('imgX0').value = a.x0; $('imgX1').value = a.x1; $('imgZ0').value = a.z0; $('imgZ1').value = a.z1; }
    info(`画像 ${img.width}×${img.height}。` + (fromMapInfo ? 'map_info.json の範囲を使っています' : '左の「画像の範囲」に、画像の四辺のワールド座標を入れてください'));
    $('drop').hidden = true;
    fit(imgBounds());
    refreshAll();
  }

  // /map_info.json: map_min / map_max = /map.img が覆う範囲、grid_zero = 方眼の左上、grid_steps = 1マス。
  // [0] を X、[1] を Z（北が正）として扱う。grid_zero[1] が正の大きい値（左上）なのでそう読んだが、公式の説明はなく推定
  function applyMapInfo(j) {
    $('imgX0').value = j.map_min[0]; $('imgX1').value = j.map_max[0];
    $('imgZ0').value = j.map_min[1]; $('imgZ1').value = j.map_max[1];
    if (Array.isArray(j.grid_zero) && Array.isArray(j.grid_size)) {
      $('areaX0').value = j.grid_zero[0]; $('areaX1').value = +(j.grid_zero[0] + j.grid_size[0]).toFixed(2);
      $('areaZ1').value = j.grid_zero[1]; $('areaZ0').value = +(j.grid_zero[1] - j.grid_size[1]).toFixed(2);
    }
    if (Array.isArray(j.grid_steps)) $('gridStep').value = j.grid_steps[0];
    $('imgBounds').hidden = false;
    info('map_info.json の範囲を入れました');
  }

  // 陰影＋高さの色（地図風）
  function renderRelief(hm) {
    const c = document.createElement('canvas'); c.width = hm.w; c.height = hm.h;
    const g = c.getContext('2d'), id = g.createImageData(hm.w, hm.h), px = id.data, v = hm.values;
    const zk = hm.scale / hm.cell; // 正規化値の差を m/m の傾きに
    const stops = [[0, [70, 110, 70]], [0.35, [150, 160, 90]], [0.65, [170, 130, 80]], [1, [235, 230, 220]]];
    const color = (t) => {
      for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) {
        const [t0, c0] = stops[i - 1], [t1, c1] = stops[i], k = (t - t0) / (t1 - t0);
        return [0, 1, 2].map((j) => c0[j] + (c1[j] - c0[j]) * k);
      }
      return stops[stops.length - 1][1];
    };
    const [lo, hi] = Heightmap.range(v), span = hi - lo || 1;
    for (let y = 0; y < hm.h; y++) {
      const row = hm.h - 1 - y; // Z が大きい（北）を上に
      for (let x = 0; x < hm.w; x++) {
        const i = y * hm.w + x;
        const dx = (v[y * hm.w + Math.min(x + 1, hm.w - 1)] - v[y * hm.w + Math.max(x - 1, 0)]) * zk / 2;
        const dz = (v[Math.min(y + 1, hm.h - 1) * hm.w + x] - v[Math.max(y - 1, 0) * hm.w + x]) * zk / 2;
        // 北西から光
        const shade = Math.max(0, Math.min(1, 0.75 + (-dx + dz) * 0.9));
        const col = color((v[i] - lo) / span);
        const o = (row * hm.w + x) * 4;
        px[o] = col[0] * shade; px[o + 1] = col[1] * shade; px[o + 2] = col[2] * shade; px[o + 3] = 255;
      }
    }
    g.putImageData(id, 0, 0);
    return c;
  }

  // ---- units.csv
  async function loadUnits(file) {
    units = UnitsCsv.parseUnitsCsv(await file.text());
    unitMap = new Map(units.map((u) => [u.id, u]));
    const dl = $('unitList'); dl.textContent = '';
    const frag = document.createDocumentFragment();
    for (const u of units) {
      const o = document.createElement('option');
      o.value = u.id; o.label = u.full && u.full !== u.name ? `${u.name}（${u.full}）` : u.name;
      frag.appendChild(o);
    }
    dl.appendChild(frag);
    $('unitHint').textContent = `${units.length} 件を読みました（飛行機・艦艇も混ざっています。地上車両を選んでください）`;
    refreshAll();
  }
  const unitLabel = (id) => { const u = unitMap.get(id); return u ? u.name : ''; };

  // ---- 描画
  function resize() {
    const r = vp.getBoundingClientRect();
    canvas.width = Math.max(1, r.width * devicePixelRatio); canvas.height = Math.max(1, r.height * devicePixelRatio);
    draw();
  }

  function draw() {
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    ctx.clearRect(0, 0, W(), H());
    const b = imgBounds();
    if (bg && b) {
      const [sx0, sy0] = toScreen(b.x0, b.z1), [sx1, sy1] = toScreen(b.x1, b.z0);
      ctx.imageSmoothingEnabled = view.s * (bg.kind === 'hm' ? bg.hm.cell : 1) < 2;
      ctx.drawImage(bg.img, sx0, sy0, sx1 - sx0, sy1 - sy0);
    }
    drawGrid();
    const a = areaBounds();
    if (a) {
      const [ax0, ay0] = toScreen(a.x0, a.z1), [ax1, ay1] = toScreen(a.x1, a.z0);
      ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
      ctx.strokeRect(ax0, ay0, ax1 - ax0, ay1 - ay0); ctx.setLineDash([]);
    }
    if (P.spawnA) drawSpawn(P.spawnA, '#5aa7e0', 'A', sel && sel.kind === 'spawnA');
    const sb = P.spawnB || (P.spawnA ? MissionBlk.autoSpawnB(P) : null);
    if (sb) drawSpawn(sb, '#c98a3a', P.spawnB ? 'B' : 'B（自動）', sel && sel.kind === 'spawnB', !P.spawnB);
    P.enemies.forEach((e, i) => drawEnemy(e, i, sel && sel.kind === 'enemy' && sel.i === i));
  }

  function drawGrid() {
    const step = numv('gridStep');
    if (!step || step * view.s < 12) return;
    const [wx0, wz1] = toWorld(0, 0), [wx1, wz0] = toWorld(W(), H());
    const a = areaBounds(), bx = a ? a.x0 : 0, bz = a ? a.z1 : 0; // 戦闘区域の北西の角から数える
    ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 1; ctx.beginPath();
    for (let x = bx + Math.ceil((wx0 - bx) / step) * step; x <= wx1; x += step) { const [sx] = toScreen(x, 0); ctx.moveTo(sx, 0); ctx.lineTo(sx, H()); }
    for (let z = bz + Math.ceil((wz0 - bz) / step) * step; z <= wz1; z += step) { const [, sy] = toScreen(0, z); ctx.moveTo(0, sy); ctx.lineTo(W(), sy); }
    ctx.stroke();
    // 戦闘区域の中だけ、ゲームのミニマップと同じ呼び方（列 1,2,… = 西→東、行 a,b,… = 北→南）を書く
    if (!a) return;
    ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.font = '11px system-ui, sans-serif';
    const cols = Math.round((a.x1 - a.x0) / step), rows = Math.round((a.z1 - a.z0) / step);
    if (cols > 26 || rows > 26) return;
    const [, top] = toScreen(0, a.z1), [left] = toScreen(a.x0, 0);
    for (let i = 0; i < cols; i++) { const [sx] = toScreen(a.x0 + (i + 0.5) * step, 0); ctx.fillText(String(i + 1), sx - 3, top + 13); }
    for (let j = 0; j < rows; j++) { const [, sy] = toScreen(0, a.z1 - (j + 0.5) * step); ctx.fillText(String.fromCharCode(97 + j), left + 4, sy + 4); }
  }

  function arrow(sx, sy, deg, len) {
    const r = deg * Math.PI / 180, dx = Math.sin(r), dy = -Math.cos(r);
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + dx * len, sy + dy * len); ctx.stroke();
  }

  function drawSpawn(sp, color, label, selected, ghost) {
    const [sx, sy] = toScreen(sp.x, sp.z);
    // スポーンエリアの並び（実際に書き出す位置）
    const pos = MissionBlk.spawnPositions({ ...sp, y: 0 });
    ctx.globalAlpha = ghost ? 0.5 : 1;
    ctx.strokeStyle = color; ctx.lineWidth = 2;
    const [p0x, p0y] = toScreen(pos[0][0], pos[0][2]), [p1x, p1y] = toScreen(pos[pos.length - 1][0], pos[pos.length - 1][2]);
    ctx.beginPath(); ctx.moveTo(p0x, p0y); ctx.lineTo(p1x, p1y); ctx.stroke();
    ctx.beginPath(); ctx.arc(sx, sy, selected ? 9 : 7, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill();
    if (selected) { ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.strokeStyle = color; }
    arrow(sx, sy, sp.heading, 24);
    ctx.fillStyle = '#fff'; ctx.font = '12px system-ui, sans-serif';
    ctx.fillText(label, sx + 10, sy - 8);
    ctx.globalAlpha = 1;
  }

  function drawEnemy(e, i, selected) {
    const [sx, sy] = toScreen(e.x, e.z);
    const r = e.heading * Math.PI / 180, size = selected ? 11 : 9;
    const pt = (a, d) => [sx + Math.sin(r + a) * d, sy - Math.cos(r + a) * d];
    ctx.beginPath();
    ctx.moveTo(...pt(0, size)); ctx.lineTo(...pt(2.5, size * 0.8)); ctx.lineTo(...pt(-2.5, size * 0.8)); ctx.closePath();
    ctx.fillStyle = '#e0705a'; ctx.fill();
    ctx.lineWidth = selected ? 2 : 1; ctx.strokeStyle = selected ? '#fff' : '#3a1a14'; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(String(i + 1), sx + 10, sy + 4);
  }

  // ---- 表示範囲
  function fit(b) {
    if (!b) return;
    view.cx = (b.x0 + b.x1) / 2; view.cz = (b.z0 + b.z1) / 2;
    view.s = Math.min(W() / (b.x1 - b.x0), H() / (b.z1 - b.z0)) * 0.95;
    draw();
  }

  // ---- 操作
  function hit(sx, sy) {
    for (let i = P.enemies.length - 1; i >= 0; i--) {
      const [ex, ey] = toScreen(P.enemies[i].x, P.enemies[i].z);
      if (Math.hypot(ex - sx, ey - sy) < 12) return { kind: 'enemy', i };
    }
    for (const k of ['spawnA', 'spawnB']) {
      if (!P[k]) continue;
      const [x, y] = toScreen(P[k].x, P[k].z);
      if (Math.hypot(x - sx, y - sy) < 12) return { kind: k };
    }
    return null;
  }
  const selObj = () => (!sel ? null : sel.kind === 'enemy' ? P.enemies[sel.i] : P[sel.kind]);

  let drag = null;
  vp.addEventListener('contextmenu', (e) => e.preventDefault());
  vp.addEventListener('pointerdown', (e) => {
    vp.focus();
    const r = vp.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    vp.setPointerCapture(e.pointerId);
    if (e.button === 2 || e.button === 1) { drag = { pan: true, sx, sy, cx: view.cx, cz: view.cz }; vp.style.cursor = 'grabbing'; return; }
    if (e.button !== 0) return;
    const h = hit(sx, sy);
    if (h) { sel = h; drag = { move: true, rotate: e.shiftKey }; refreshAll(); return; }
    const [x, z] = toWorld(sx, sy);
    if (mode === 'enemy') {
      const unit = $('unitInput').value.trim();
      const heading = $('placeFacing').value === 'spawn' && P.spawnA ? Math.round(MissionBlk.headingTo({ x, z }, P.spawnA)) : (numv('placeHeading') || 0);
      P.enemies.push({ x, z, heading, unit });
      sel = { kind: 'enemy', i: P.enemies.length - 1 };
    } else if (mode === 'spawnA' || mode === 'spawnB') {
      const target = mode === 'spawnA' ? (P.enemies.length ? centroidOf(P.enemies) : null) : P.spawnA;
      const heading = target ? Math.round(MissionBlk.headingTo({ x, z }, target)) : 0;
      P[mode] = { x, z, heading };
      sel = { kind: mode };
    } else sel = null;
    drag = { move: true };
    refreshAll();
  });
  vp.addEventListener('pointermove', (e) => {
    const r = vp.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    const [x, z] = toWorld(sx, sy), g = groundAt(x, z);
    $('cursor').textContent = `X ${x.toFixed(1)}  Z ${z.toFixed(1)}` + (g !== undefined ? `  高さ ${g.toFixed(1)} m` : '');
    if (!drag) return;
    if (drag.pan) { view.cx = drag.cx - (sx - drag.sx) / view.s; view.cz = drag.cz + (sy - drag.sy) / view.s; draw(); return; }
    const o = selObj();
    if (!o || !drag.move) return;
    if (drag.rotate || e.shiftKey) o.heading = Math.round(MissionBlk.headingTo(o, { x, z }));
    else { o.x = x; o.z = z; }
    refreshAll(true);
  });
  const endDrag = () => { if (drag) { drag = null; vp.style.cursor = ''; refreshAll(); } };
  vp.addEventListener('pointerup', endDrag);
  vp.addEventListener('pointercancel', endDrag);
  vp.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = vp.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    const [x, z] = toWorld(sx, sy);
    view.s = Math.min(50, Math.max(0.02, view.s * Math.exp(-e.deltaY * 0.0015)));
    view.cx = x - (sx - W() / 2) / view.s; view.cz = z + (sy - H() / 2) / view.s;
    draw();
  }, { passive: false });
  vp.addEventListener('keydown', (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); deleteSel(); }
  });

  function deleteSel() {
    if (!sel) return;
    if (sel.kind === 'enemy') P.enemies.splice(sel.i, 1); else P[sel.kind] = null;
    sel = null; refreshAll();
  }
  function centroidOf(list) {
    let x = 0, z = 0; for (const e of list) { x += e.x; z += e.z; }
    return { x: x / list.length, z: z / list.length };
  }

  // ---- 左の欄
  document.querySelectorAll('.modes button').forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.mode;
    document.querySelectorAll('.modes button').forEach((x) => x.classList.toggle('active', x === b));
  }));

  function refreshSel() {
    const o = selObj();
    $('selBox').hidden = !o;
    if (!o) return;
    const isEnemy = sel.kind === 'enemy';
    $('selName').textContent = isEnemy ? `敵 ${sel.i + 1}` : sel.kind === 'spawnA' ? '自分のスポーン' : '敵チームのスポーン';
    $('selUnitRow').hidden = !isEnemy; $('selUnitName').hidden = !isEnemy; $('btnFaceSpawn').hidden = !isEnemy;
    const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
    if (isEnemy) { set('selUnit', o.unit); $('selUnitName').textContent = unitLabel(o.unit); }
    set('selHeading', Math.round(o.heading));
    set('selX', o.x.toFixed(1)); set('selZ', o.z.toFixed(1));
    set('selY', Number.isFinite(o.y) ? o.y : '');
    const g = groundAt(o.x, o.z);
    $('selYHint').textContent = g !== undefined ? `空欄なら地面の高さ ${g.toFixed(1)} m を使う` : `空欄なら既定の高さ ${numv('defaultY') ?? 0} m を使う`;
  }
  const onSel = (id, fn) => $(id).addEventListener('input', () => { const o = selObj(); if (o) { fn(o, $(id).value); refreshAll(true); } });
  onSel('selUnit', (o, v) => { o.unit = v.trim(); });
  onSel('selHeading', (o, v) => { const n = parseFloat(v); if (Number.isFinite(n)) o.heading = ((n % 360) + 360) % 360; });
  onSel('selX', (o, v) => { const n = parseFloat(v); if (Number.isFinite(n)) o.x = n; });
  onSel('selZ', (o, v) => { const n = parseFloat(v); if (Number.isFinite(n)) o.z = n; });
  onSel('selY', (o, v) => { const n = parseFloat(v); o.y = Number.isFinite(n) ? n : undefined; });
  $('btnDelete').onclick = deleteSel;
  $('btnFaceSpawn').onclick = () => { const o = selObj(); if (o && P.spawnA) { o.heading = Math.round(MissionBlk.headingTo(o, P.spawnA)); refreshAll(); } };
  $('btnFaceAll').onclick = () => { if (!P.spawnA) return info('先に自分のスポーンを置いてください'); P.enemies.forEach((e) => { e.heading = Math.round(MissionBlk.headingTo(e, P.spawnA)); }); refreshAll(); };
  $('btnClearEnemies').onclick = () => { if (P.enemies.length && confirm(`敵 ${P.enemies.length} 両を全部消しますか？`)) { P.enemies = []; sel = null; refreshAll(); } };

  function refreshList() {
    const ol = $('enemyList'); ol.textContent = '';
    $('enemyCount').textContent = P.enemies.length;
    P.enemies.forEach((e, i) => {
      const li = document.createElement('li');
      const nm = unitLabel(e.unit);
      li.textContent = (e.unit || '（車両が空）') + (nm ? ` ${nm}` : '');
      li.title = `X ${e.x.toFixed(1)} Z ${e.z.toFixed(1)} 向き ${Math.round(e.heading)}°`;
      if (sel && sel.kind === 'enemy' && sel.i === i) li.className = 'sel';
      li.onclick = () => { sel = { kind: 'enemy', i }; refreshAll(); };
      ol.appendChild(li);
    });
  }

  // ---- ミッションの組み立て
  function gather() {
    const withY = (o) => (o ? { ...o, y: yOf(o) } : null);
    const p = {
      level: $('level').value.trim(), title: $('title').value, desc: $('desc').value, objective: $('objective').value,
      timeLimit: numv('timeLimit'), weather: $('weather').value, environment: $('environment').value,
      enemyCannotShoot: $('enemyCannotShoot').checked, enemyImmortal: $('enemyImmortal').checked,
      defaultY: numv('defaultY') ?? 0,
      spawnA: withY(P.spawnA), spawnB: withY(P.spawnB), enemies: P.enemies.map(withY),
    };
    if (p.spawnA && !p.spawnB) p.spawnB = withY(MissionBlk.autoSpawnB(p));
    return p;
  }

  function refreshChecks() {
    const p = gather(), { errors, warnings } = MissionBlk.validate(p), ul = $('checks');
    ul.textContent = '';
    const add = (t, c) => { const li = document.createElement('li'); li.textContent = t; if (c) li.className = c; ul.appendChild(li); };
    errors.forEach((t) => add(t, 'err')); warnings.forEach((t) => add(t, 'warn'));
    if (units.length) P.enemies.forEach((e, i) => { if (e.unit && !unitMap.has(e.unit)) add(`敵 ${i + 1}: ${e.unit} は units.csv にない名前です`, 'warn'); });
    if (!bg || bg.kind !== 'hm') add('高さデータなし: 全部を既定の高さ（または個別の Y）に置きます', 'warn');
    if (!P.spawnB && P.spawnA) add('敵チームのスポーンは自動で置きます（敵の群れの奥 150 m）');
    if (!errors.length) add('書き出せます');
    $('btnExport').disabled = errors.length > 0;
  }

  function refreshAll(light) {
    draw(); refreshSel();
    if (!light) { refreshList(); refreshChecks(); }
  }

  // ---- ファイル
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const safeName = () => ($('title').value.trim() || 'mission').replace(/[\\/:*?"<>|\s]+/g, '_');

  $('btnExport').onclick = () => {
    const p = gather(), v = MissionBlk.validate(p);
    if (v.errors.length) return info(v.errors[0]);
    const text = MissionBlk.build(p);
    download(safeName() + '.blk', text, 'text/plain');
    info(`書き出しました（${(text.length / 1024).toFixed(1)} KB、敵 ${p.enemies.length} 両）`);
  };

  const FIELDS = ['level', 'title', 'desc', 'objective', 'timeLimit', 'weather', 'environment', 'defaultY',
    'areaX0', 'areaX1', 'areaZ0', 'areaZ1', 'gridStep', 'imgX0', 'imgX1', 'imgZ0', 'imgZ1'];
  $('btnSave').onclick = () => {
    const settings = {};
    for (const k of FIELDS) settings[k] = $(k).value;
    settings.enemyCannotShoot = $('enemyCannotShoot').checked; settings.enemyImmortal = $('enemyImmortal').checked;
    download(safeName() + '.mission_maker.json', JSON.stringify({ format: 'wt_mission_maker', version: 1, settings, ...P }, null, 1), 'application/json');
  };
  function loadProject(j) {
    if (j.format !== 'wt_mission_maker') throw new Error('このツールで保存した作業ファイルではありません');
    for (const k of FIELDS) if (j.settings && k in j.settings) $(k).value = j.settings[k];
    $('enemyCannotShoot').checked = !!j.settings?.enemyCannotShoot; $('enemyImmortal').checked = !!j.settings?.enemyImmortal;
    P.spawnA = j.spawnA || null; P.spawnB = j.spawnB || null; P.enemies = Array.isArray(j.enemies) ? j.enemies : [];
    sel = null; refreshAll();
    info(`作業を開きました（敵 ${P.enemies.length} 両）`);
  }

  async function handleFiles(list) {
    const files = [...list];
    try {
      const csv = files.find((f) => /\.csv$/i.test(f.name));
      if (csv) await loadUnits(csv);
      const proj = files.find((f) => /mission_maker\.json$/i.test(f.name));
      if (proj) loadProject(JSON.parse(await proj.text()));
      const rest = files.filter((f) => f !== csv && f !== proj);
      if (rest.some((f) => /\.(png|jpe?g|webp|img|json)$/i.test(f.name))) await loadBackground(rest);
    } catch (err) { info('読み込めませんでした: ' + err.message); console.error(err); }
  }

  $('btnBg').onclick = () => $('bgInput').click();
  $('btnUnits').onclick = () => $('unitsInput').click();
  $('btnLoad').onclick = () => $('projInput').click();
  $('bgInput').onchange = (e) => { handleFiles(e.target.files); e.target.value = ''; };
  $('unitsInput').onchange = (e) => { handleFiles(e.target.files); e.target.value = ''; };
  $('projInput').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (f) try { loadProject(JSON.parse(await f.text())); } catch (err) { info('読み込めませんでした: ' + err.message); }
  };
  vp.addEventListener('dragover', (e) => { e.preventDefault(); vp.classList.add('dragover'); });
  vp.addEventListener('dragleave', () => vp.classList.remove('dragover'));
  vp.addEventListener('drop', (e) => { e.preventDefault(); vp.classList.remove('dragover'); handleFiles(e.dataTransfer.files); });

  $('btnFit').onclick = () => fit(imgBounds() || areaBounds());
  $('btnFitArea').onclick = () => fit(areaBounds());
  for (const id of ['areaX0', 'areaX1', 'areaZ0', 'areaZ1', 'gridStep', 'imgX0', 'imgX1', 'imgZ0', 'imgZ1']) $(id).addEventListener('input', () => draw());
  for (const id of ['level', 'defaultY', 'enemyCannotShoot', 'enemyImmortal']) $(id).addEventListener('input', () => refreshAll());

  function info(t) { $('info').textContent = t; }

  window.addEventListener('resize', resize);
  resize();
  fit(areaBounds());
  refreshAll();
  // テスト用
  window.__mm = { P, gather, view, toScreen };
})();
