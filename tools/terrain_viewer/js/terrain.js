// 地形ビューア: 高さデータを段彩・陰影・等高線で表示し、断面図と 3D 表示を出す
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const HM = window.Heightmap;

  const st = {
    src: null,         // { width, height, values, normalized }
    name: '',
    H: null,           // メートル（データなしは NaN）
    hRange: [0, 0],
    img: null,         // 表示用（データ解像度）の canvas
    zoom: 1, panX: 0, panY: 0,
    picking: false, pts: [], cropping: false, cropRect: null, full: null,
    three: null,
  };

  // ---------- 配色 ----------
  const PALETTES = {
    topo: [[0, [74, 128, 70]], [0.2, [130, 170, 90]], [0.4, [222, 214, 140]], [0.6, [196, 150, 88]], [0.8, [140, 96, 64]], [0.92, [170, 160, 150]], [1, [245, 245, 245]]],
    gray: [[0, [30, 30, 30]], [1, [235, 235, 235]]],
    turbo: [[0, [48, 18, 59]], [0.15, [70, 110, 230]], [0.3, [30, 190, 220]], [0.45, [60, 240, 120]], [0.6, [190, 240, 50]], [0.75, [250, 180, 40]], [0.9, [230, 80, 20]], [1, [122, 4, 3]]],
  };
  function lerpPal(pal, t) {
    if (!(t > 0)) return pal[0][1];
    if (t >= 1) return pal[pal.length - 1][1];
    for (let i = 1; i < pal.length; i++) {
      if (t <= pal[i][0]) {
        const [t0, c0] = pal[i - 1], [t1, c1] = pal[i], k = (t - t0) / (t1 - t0);
        return [c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k];
      }
    }
    return pal[pal.length - 1][1];
  }

  function niceStep(span, count) {
    const raw = span / count;
    if (!(raw > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * p) return m * p;
    return 10 * p;
  }

  function numOr(id, def) { const v = $(id).value.trim(); return v === '' || isNaN(Number(v)) ? def : Number(v); }

  function settings() {
    const [lo, hi] = st.hRange;
    const cMin = numOr('cMin', lo), cMax = numOr('cMax', hi);
    const cStepIn = numOr('contourStep', 0);
    return {
      pal: PALETTES[$('palette').value] || PALETTES.topo,
      cMin, cMax: cMax > cMin ? cMax : cMin + 1,
      band: Math.max(0, numOr('bandStep', 0)),
      water: numOr('water', null),
      shade: $('shade').checked, shadeK: Number($('shadeK').value),
      contour: $('contour').checked,
      cStep: cStepIn > 0 ? cStepIn : niceStep(hi - lo, 20),
      cell: Math.max(1e-6, numOr('cellSize', 1)),
      flipY: $('flipY').checked,
    };
  }

  // 高さ -> 色（陰影なし）
  function colorOf(h, s) {
    if (h !== h) return [20, 21, 23];
    if (s.water !== null && h <= s.water) {
      const d = Math.min(1, (s.water - h) / Math.max(1, (s.cMax - s.cMin) * 0.3));
      return [70 - 40 * d, 120 - 50 * d, 170 - 40 * d];
    }
    let v = h;
    if (s.band > 0) v = Math.floor(h / s.band) * s.band + s.band / 2;
    return lerpPal(s.pal, (v - s.cMin) / (s.cMax - s.cMin));
  }

  // ---------- データの準備 ----------
  function buildHeights() {
    const { width: w, height: h, values, normalized } = st.src;
    const off = numOr('hOffset', 0), sc = numOr('hScale', 1), hole = $('zeroIsHole').checked;
    const H = new Float32Array(w * h);
    for (let i = 0; i < H.length; i++) {
      const v = values[i];
      H[i] = (hole && v === 0) || v !== v ? NaN : off + sc * v;
    }
    st.H = H;
    st.hRange = HM.range(H);
    void normalized;
  }

  function autoRange() {
    const [lo, hi] = st.hRange;
    const r = (x) => Math.round(x * 10) / 10;
    $('cMin').value = r(lo); $('cMax').value = r(hi);
  }

  // 表示用画像（データ解像度）を作る。表示上の行 r はデータの行 flipY ? h-1-r : r
  function render() {
    if (!st.H) return;
    const s = settings(), { width: w, height: h } = st.src, H = st.H;
    if (!st.img || st.img.width !== w || st.img.height !== h) { st.img = document.createElement('canvas'); st.img.width = w; st.img.height = h; }
    const ctx = st.img.getContext('2d');
    const id = ctx.createImageData(w, h), px = id.data;
    const alt = 45 * Math.PI / 180, az = 315 * Math.PI / 180;
    // 光の向き（x = 東, y = 北, z = 上）。データの行が増える方向を北とみなす
    const L = [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)];
    const at = (x, y) => H[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
    const lvl = (v) => Math.floor(v / s.cStep);
    for (let y = 0; y < h; y++) {
      const r = s.flipY ? h - 1 - y : y;
      for (let x = 0; x < w; x++) {
        const hv = H[y * w + x];
        let [cr, cg, cb] = colorOf(hv, s);
        if (hv === hv && s.shade) {
          let hl = at(x - 1, y), hr = at(x + 1, y), hd = at(x, y - 1), hu = at(x, y + 1);
          if (hl !== hl) hl = hv; if (hr !== hr) hr = hv; if (hd !== hd) hd = hv; if (hu !== hu) hu = hv;
          const dx = (hr - hl) / (2 * s.cell), dy = (hu - hd) / (2 * s.cell) * (s.flipY ? 1 : -1);
          const n = 1 / Math.sqrt(dx * dx + dy * dy + 1);
          const lit = Math.max(0, (-dx * L[0] - dy * L[1] + L[2]) * n);
          const f = Math.max(0, Math.min(1.5, 1 + s.shadeK * (lit / L[2] - 1)));
          cr *= f; cg *= f; cb *= f;
        }
        if (hv === hv && s.contour) {
          const a = lvl(hv), hr = at(x + 1, y), hu = at(x, y + 1);
          const b = hr === hr ? lvl(hr) : a, c = hu === hu ? lvl(hu) : a;
          if (a !== b || a !== c) {
            const top = Math.max(a, b, c);
            const k = top % 5 === 0 ? 0.75 : 0.45;
            cr = cr * (1 - k) + 40 * k; cg = cg * (1 - k) + 28 * k; cb = cb * (1 - k) + 18 * k;
          }
        }
        const o = (r * w + x) * 4;
        px[o] = cr; px[o + 1] = cg; px[o + 2] = cb; px[o + 3] = 255;
      }
    }
    ctx.putImageData(id, 0, 0);
    drawLegend(s);
    draw();
    if (st.pts.length === 2) drawProfile();
  }

  function drawLegend(s) {
    const el = $('legend');
    el.innerHTML = '';
    const step = s.band > 0 ? s.band : niceStep(s.cMax - s.cMin, 8);
    const rows = [];
    for (let v = Math.ceil(s.cMax / step) * step; v >= Math.floor(s.cMin / step) * step && rows.length < 14; v -= step) rows.push(v);
    for (const v of rows) {
      const c = colorOf(s.band > 0 ? v + s.band / 2 : v, { ...s, water: null });
      const d = document.createElement('div'); d.className = 'row';
      d.innerHTML = `<span class="sw" style="background:rgb(${c.map(Math.round).join(',')})"></span>${fmt(v)} m`;
      el.appendChild(d);
    }
    const n = document.createElement('div'); n.className = 'row';
    n.textContent = s.contour ? `等高線 ${fmt(s.cStep)} m（太線 ${fmt(s.cStep * 5)} m）` : '';
    el.appendChild(n);
  }
  const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : (+v.toFixed(2)).toString());

  // ---------- 2D 表示 ----------
  const cv = $('map');
  function draw() {
    const dpr = window.devicePixelRatio || 1, vw = cv.clientWidth, vh = cv.clientHeight;
    if (cv.width !== Math.round(vw * dpr) || cv.height !== Math.round(vh * dpr)) { cv.width = Math.round(vw * dpr); cv.height = Math.round(vh * dpr); }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);
    if (!st.img) return;
    ctx.imageSmoothingEnabled = st.zoom < 2;
    ctx.drawImage(st.img, st.panX, st.panY, st.img.width * st.zoom, st.img.height * st.zoom);
    if (st.pts.length) {
      const sp = st.pts.map(toScreen);
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.moveTo(sp[0][0], sp[0][1]); if (sp[1]) ctx.lineTo(sp[1][0], sp[1][1]); ctx.stroke();
      ctx.font = 'bold 13px system-ui';
      sp.forEach((p, i) => { ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, Math.PI * 2); ctx.fill(); ctx.fillText(i ? 'B' : 'A', p[0] + 6, p[1] - 6); });
    }
    if (st.cropRect) {
      const [a, b] = st.cropRect.map(toScreen);
      ctx.setLineDash([6, 4]); ctx.lineWidth = 2; ctx.strokeStyle = '#fff';
      ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      ctx.setLineDash([]);
    }
  }
  function fit() {
    if (!st.img) return;
    const vw = cv.clientWidth, vh = cv.clientHeight;
    st.zoom = Math.min(vw / st.img.width, vh / st.img.height) * 0.95;
    st.panX = (vw - st.img.width * st.zoom) / 2; st.panY = (vh - st.img.height * st.zoom) / 2;
    draw();
  }
  // 画面座標 <-> 表示画像の座標（列, 表示行）
  const toImg = (sx, sy) => [(sx - st.panX) / st.zoom, (sy - st.panY) / st.zoom];
  const toScreen = (p) => [st.panX + p[0] * st.zoom, st.panY + p[1] * st.zoom];
  function heightAtImg(ix, iy) {
    // 双線形補間（表示行 -> データ行）
    const { width: w, height: h } = st.src, flip = $('flipY').checked;
    const fx = ix - 0.5, fyDisp = iy - 0.5, fy = flip ? h - 1 - fyDisp : fyDisp;
    if (fx < 0 || fy < 0 || fx > w - 1 || fy > h - 1) return NaN;
    const x0 = Math.min(w - 2, Math.floor(fx)), y0 = Math.min(h - 2, Math.floor(fy)), ax = fx - x0, ay = fy - y0;
    const g = (x, y) => st.H[y * w + x];
    return (g(x0, y0) * (1 - ax) + g(x0 + 1, y0) * ax) * (1 - ay) + (g(x0, y0 + 1) * (1 - ax) + g(x0 + 1, y0 + 1) * ax) * ay;
  }
  function worldOf(ix, iy) {
    // ピクセル中心を基準に、wt-unpack の JSON と同じ定義（X = origin_x + 列 × 1マス、Z = origin_z + データ行 × 1マス）
    const s = settings(), h = st.src.height, row = s.flipY ? h - 1 - (iy - 0.5) : iy - 0.5;
    return [st.origin[0] + (ix - 0.5) * s.cell, st.origin[1] + row * s.cell];
  }

  let drag = null;
  cv.addEventListener('pointerdown', (e) => {
    if (!st.img) return;
    if (st.cropping) {
      const p = toImg(e.offsetX, e.offsetY);
      st.cropRect = [p, p];
      cv.setPointerCapture(e.pointerId);
      return;
    }
    if (st.picking) {
      const p = toImg(e.offsetX, e.offsetY);
      if (st.pts.length >= 2) st.pts = [];
      st.pts.push(p);
      draw();
      if (st.pts.length === 2) { drawProfile(); setPicking(false); }
      return;
    }
    drag = { x: e.clientX, y: e.clientY, px: st.panX, py: st.panY };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    if (drag) { st.panX = drag.px + e.clientX - drag.x; st.panY = drag.py + e.clientY - drag.y; draw(); }
    if (st.cropping && st.cropRect) { st.cropRect[1] = toImg(e.offsetX, e.offsetY); draw(); }
    if (!st.H) return;
    const [ix, iy] = toImg(e.offsetX, e.offsetY), hv = heightAtImg(ix, iy);
    if (hv !== hv) { $('cursor').textContent = ''; return; }
    const [wx, wz] = worldOf(ix, iy);
    $('cursor').textContent = `高さ ${hv.toFixed(1)} m　X ${wx.toFixed(0)}　Z ${wz.toFixed(0)}`;
  });
  cv.addEventListener('pointerup', () => {
    drag = null;
    if (st.cropping && st.cropRect) { const r = st.cropRect; st.cropRect = null; setCropping(false); cropTo(r); }
  });
  cv.addEventListener('pointerleave', () => { $('cursor').textContent = ''; });
  cv.addEventListener('wheel', (e) => {
    if (!st.img) return;
    e.preventDefault();
    const k = Math.exp(-e.deltaY * 0.0015), [ix, iy] = toImg(e.offsetX, e.offsetY);
    st.zoom = Math.min(64, Math.max(0.02, st.zoom * k));
    st.panX = e.offsetX - ix * st.zoom; st.panY = e.offsetY - iy * st.zoom;
    draw();
  }, { passive: false });
  window.addEventListener('resize', () => { draw(); if (st.pts.length === 2) drawProfile(); });

  // ---------- 範囲の切り出し ----------
  function setCropping(on) {
    st.cropping = on;
    if (on) setPicking(false);
    $('btnCrop').classList.toggle('active', on);
    $('viewport').classList.toggle('picking', on);
    draw();
  }
  // r = 表示画像上の2点。値（換算前）を切り出し、原点をずらす。換算の設定はそのまま
  function cropTo(r) {
    const { width: w, height: h, values, normalized } = st.src, flip = $('flipY').checked, cell = settings().cell;
    const c0 = Math.max(0, Math.floor(Math.min(r[0][0], r[1][0]))), c1 = Math.min(w, Math.ceil(Math.max(r[0][0], r[1][0])));
    const r0 = Math.max(0, Math.floor(Math.min(r[0][1], r[1][1]))), r1 = Math.min(h, Math.ceil(Math.max(r[0][1], r[1][1])));
    if (c1 - c0 < 4 || r1 - r0 < 4) { draw(); return; }
    const y0 = flip ? h - r1 : r0, y1 = flip ? h - r0 : r1;   // データ行の範囲 [y0, y1)
    const nw = c1 - c0, nh = y1 - y0, out = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) out.set(values.subarray((y0 + y) * w + c0, (y0 + y) * w + c1), y * nw);
    if (!st.full) st.full = { src: st.src, origin: st.origin };
    st.origin = [st.origin[0] + c0 * cell, st.origin[1] + y0 * cell];
    st.src = { width: nw, height: nh, values: out, normalized };
    afterSrcChange(`切り出し ${nw}×${nh}（${fmt(nw * cell)}×${fmt(nh * cell)} m）`);
  }
  function uncrop() {
    if (!st.full) return;
    st.src = st.full.src; st.origin = st.full.origin; st.full = null;
    afterSrcChange('全体');
  }
  function afterSrcChange(label) {
    st.pts = []; $('profileBox').hidden = true;
    $('btnUncrop').hidden = !st.full;
    $('contourStep').value = 0;
    buildHeights(); autoRange();
    setInfo(`${st.name}　${label}　${fmt(st.hRange[0])}〜${fmt(st.hRange[1])} m`);
    render(); fit();
    if (st.three && !$('view3d').hidden) build3d(true);
  }

  // ---------- 断面図 ----------
  function setPicking(on) {
    st.picking = on;
    if (on && st.cropping) { st.cropping = false; $('btnCrop').classList.remove('active'); }
    $('btnProfile').classList.toggle('active', on);
    $('viewport').classList.toggle('picking', on);
    if (on) st.pts = [];
    draw();
  }
  function drawProfile() {
    const box = $('profileBox'); box.hidden = false;
    const pc = $('profile'), dpr = window.devicePixelRatio || 1;
    pc.width = Math.round(pc.clientWidth * dpr); pc.height = Math.round(pc.clientHeight * dpr);
    const ctx = pc.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = pc.clientWidth, Hh = pc.clientHeight;
    ctx.clearRect(0, 0, W, Hh);
    const s = settings(), [a, b] = st.pts;
    const lenPx = Math.hypot(b[0] - a[0], b[1] - a[1]), dist = lenPx * s.cell;
    const n = Math.max(2, Math.min(2000, Math.ceil(lenPx * 2)));
    const hs = [];
    for (let i = 0; i <= n; i++) { const t = i / n; hs.push(heightAtImg(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)); }
    const valid = hs.filter((v) => v === v);
    if (!valid.length) { ctx.fillStyle = '#9aa1a9'; ctx.fillText('この区間には高さデータがありません', 12, 24); return; }
    // 見通し: A の地面 + 目の高さ から、各点の地面 + 同じ高さ が見えるか
    const eye = numOr('eye', 2), h0 = hs[0] === hs[0] ? hs[0] + eye : NaN;
    const vis = new Array(n + 1).fill(true);
    if (h0 === h0) {
      let maxSlope = -Infinity;
      for (let i = 1; i <= n; i++) {
        const d = (i / n) * dist, hv = hs[i];
        if (hv !== hv) continue;
        vis[i] = (hv + eye - h0) / d >= maxSlope;
        maxSlope = Math.max(maxSlope, (hv - h0) / d);
      }
    }
    let lo = Math.min(...valid), hi = Math.max(...valid, h0 === h0 ? h0 : -Infinity);
    const pad = Math.max(2, (hi - lo) * 0.1); lo -= pad; hi += pad;
    const L = 52, R = 40, T = 14, B = 26;
    const X = (i) => L + (i / n) * (W - L - R), Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (Hh - T - B);
    ctx.font = '11px system-ui'; ctx.fillStyle = '#9aa1a9'; ctx.strokeStyle = '#3b4046'; ctx.lineWidth = 1;
    const ys = niceStep(hi - lo, 4);
    for (let v = Math.ceil(lo / ys) * ys; v <= hi; v += ys) { ctx.beginPath(); ctx.moveTo(L, Y(v)); ctx.lineTo(W - R, Y(v)); ctx.stroke(); ctx.fillText(fmt(v) + ' m', 4, Y(v) + 4); }
    const xs = niceStep(dist, 6);
    for (let d = 0; d <= dist; d += xs) { const x = L + (d / dist) * (W - L - R); ctx.fillText(fmt(d) + ' m', x - 10, Hh - 8); }
    // 地面（塗り）
    for (let i = 0; i < n; i++) {
      if (hs[i] !== hs[i] || hs[i + 1] !== hs[i + 1]) continue;
      ctx.fillStyle = vis[i + 1] ? 'rgba(130,170,90,.85)' : 'rgba(210,70,60,.85)';
      ctx.beginPath(); ctx.moveTo(X(i), Y(hs[i])); ctx.lineTo(X(i + 1), Y(hs[i + 1])); ctx.lineTo(X(i + 1), Hh - B); ctx.lineTo(X(i), Hh - B); ctx.fill();
    }
    if (h0 === h0) {
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(X(0), Y(h0), 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = '#e3e5e8';
    const hidden = vis.filter((v) => !v).length / (n + 1);
    ctx.fillText(`A→B ${fmt(dist)} m　高低差 ${fmt((hs[n] - hs[0]) || 0)} m　A から見えない区間 ${(hidden * 100).toFixed(0)}%（赤）`, L, 11);
  }

  // ---------- 3D ----------
  function open3d() {
    if (!st.H) return;
    $('view3d').hidden = false;
    const el = $('gl');
    if (!st.three) {
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(window.devicePixelRatio || 1);
      el.appendChild(renderer.domElement);
      const scene = new THREE.Scene(); scene.background = new THREE.Color(0x141517);
      const camera = new THREE.PerspectiveCamera(50, 1, 1, 1e6);
      const controls = new THREE.OrbitControls(camera, renderer.domElement);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 0.55));
      const sun = new THREE.DirectionalLight(0xffffff, 0.75); sun.position.set(-1, 1.2, -1); scene.add(sun);
      st.three = { renderer, scene, camera, controls, mesh: null };
      const loop = () => { if (!$('view3d').hidden) { controls.update(); renderer.render(scene, camera); } requestAnimationFrame(loop); };
      loop();
      new ResizeObserver(() => resize3d()).observe(el);
    }
    build3d(true);
    resize3d();
  }
  function resize3d() {
    const t = st.three, el = $('gl'); if (!t) return;
    const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return;
    t.renderer.setSize(w, h); t.camera.aspect = w / h; t.camera.updateProjectionMatrix();
  }
  function build3d(resetCam) {
    const t = st.three, s = settings(), { width: w, height: h } = st.src;
    const exag = Number($('exag').value);
    const step = Math.max(1, Math.ceil(Math.max(w, h) / 512));
    const nx = Math.floor((w - 1) / step) + 1, ny = Math.floor((h - 1) / step) + 1;
    const pos = new Float32Array(nx * ny * 3), col = new Float32Array(nx * ny * 3);
    const [lo, hi] = st.hRange, W = (w - 1) * s.cell, D = (h - 1) * s.cell;
    for (let gy = 0; gy < ny; gy++) {
      for (let gx = 0; gx < nx; gx++) {
        const x = gx * step, r = gy * step;                 // r = 表示行（上が奥）
        const y = s.flipY ? h - 1 - r : r;
        const hv = st.H[y * w + x], i = (gy * nx + gx) * 3;
        pos[i] = x * s.cell - W / 2; pos[i + 1] = ((hv === hv ? hv : lo) - lo) * exag; pos[i + 2] = r * s.cell - D / 2;
        const c = colorOf(hv, s); col[i] = c[0] / 255; col[i + 1] = c[1] / 255; col[i + 2] = c[2] / 255;
      }
    }
    const idx = [];
    for (let gy = 0; gy < ny - 1; gy++) for (let gx = 0; gx < nx - 1; gx++) {
      const a = gy * nx + gx, b = a + 1, c = a + nx, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    if (t.mesh) { t.scene.remove(t.mesh); t.mesh.geometry.dispose(); }
    t.mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    t.scene.add(t.mesh);
    if (resetCam) {
      const span = Math.max(W, D);
      t.camera.near = span / 1000; t.camera.far = span * 20; t.camera.updateProjectionMatrix();
      t.camera.position.set(0, span * 0.6 + (hi - lo) * exag, span * 0.8);
      t.controls.target.set(0, (hi - lo) * exag * 0.3, 0); t.controls.update();
    }
  }
  $('exag').addEventListener('input', () => { $('exagOut').textContent = $('exag').value; if (st.three && !$('view3d').hidden) build3d(false); });

  // ---------- 読み込み ----------
  st.origin = [0, 0];
  function setInfo(text) { $('info').textContent = text; }

  function loadData(src, name, meta, hint) {
    st.src = src; st.name = name; st.pts = []; $('profileBox').hidden = true;
    st.full = null; $('btnUncrop').hidden = true;
    $('hOffset').value = meta.offset; $('hScale').value = meta.scale; $('cellSize').value = meta.cellSize;
    $('zeroIsHole').checked = !!meta.zeroIsHole;
    st.origin = meta.origin || [0, 0];
    $('mapHint').textContent = hint;
    $('drop').hidden = true;
    $('contourStep').value = 0; $('bandStep').value = 0;
    buildHeights(); autoRange();
    setInfo(`${name}　${src.width}×${src.height}　${fmt(st.hRange[0])}〜${fmt(st.hRange[1])} m　全体 ${fmt(src.width * meta.cellSize)}×${fmt(src.height * meta.cellSize)} m`);
    render(); fit();
    if (st.three && !$('view3d').hidden) build3d(true);
  }

  async function openFiles(files) {
    files = [...files];
    const base = (f) => f.name.replace(/\.[^.]+$/, '').toLowerCase();
    try {
      let blk = null, jsons = {};
      for (const f of files) {
        if (/\.blk$/i.test(f.name)) blk = HM.parseBlk(await f.text());
        else if (/\.json$/i.test(f.name)) jsons[base(f)] = HM.parseWtUnpackJson(await f.text());
      }
      const data = files.find((f) => /\.(png|r32|r16|raw)$/i.test(f.name));
      if (/\.zst$/i.test(files.map((f) => f.name).join(' '))) throw new Error('.zst（圧縮）のままでは読めません。zstd で解凍した .r32 を選んでください');
      if (!data) throw new Error('高さデータ（.png / .r32 / .r16）が選ばれていません');
      const buf = await data.arrayBuffer();
      if (/\.png$/i.test(data.name)) {
        const src = await HM.decodePng(buf);
        const j = jsons[base(data)] || Object.values(jsons)[0];
        if (j) loadData(src, data.name, { ...j }, `JSON の値で換算: ${fmt(j.offset)} 〜 ${fmt(j.offset + j.scale)} m、1マス ${j.cellSize} m（${j.source || 'wt-unpack'}）`);
        else loadData(src, data.name, { offset: 0, scale: src.bitDepth === 16 ? 1000 : 255, cellSize: 1 },
          `換算情報がないので仮に 0〜${src.bitDepth === 16 ? 1000 : 255} m としています。正しい値を入れて「換算を反映」を押してください`);
      } else {
        const kind = /\.r32$/i.test(data.name) ? 'r32' : /\.r16$/i.test(data.name) ? 'r16' : (buf.byteLength % 4 === 0 && blk ? 'r32' : 'r16');
        const src = HM.decodeRaw(buf, kind, blk && blk.sizeX, blk && blk.sizeY);
        const [lo, hi] = HM.range(src.values);
        // r32 が 0〜1 程度なら正規化値とみなして blk の倍率を使う（推定。値がメートルならそのまま）
        const looksNormalized = src.normalized || (lo >= -0.01 && hi <= 1.01);
        if (blk && looksNormalized && blk.heightScale !== undefined) {
          loadData(src, data.name, { offset: blk.heightOffset || 0, scale: blk.heightScale, cellSize: blk.cellSize || 1, origin: blk.origin },
            `blk の heightOffset / heightScale で換算しています（値が 0〜1 だったための推定）。1マス ${blk.cellSize} m`);
        } else {
          loadData(src, data.name, { offset: 0, scale: src.normalized ? 1000 : 1, cellSize: (blk && blk.cellSize) || 1, origin: blk && blk.origin },
            src.normalized ? '換算情報がないので仮に 0〜1000 m としています' : '値をそのままメートルとして表示しています');
        }
      }
    } catch (err) {
      alert('読み込めませんでした: ' + err.message);
    }
  }

  // 作り物の地形（ゲームデータは使わない）
  function demo() {
    const w = 512, h = 512, vals = new Float32Array(w * h);
    const rnd = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
    const noise = (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
      const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
      const a = rnd(xi, yi), b = rnd(xi + 1, yi), c = rnd(xi, yi + 1), d = rnd(xi + 1, yi + 1);
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let f = 0, amp = 1, fr = 1 / 96;
      for (let o = 0; o < 5; o++) { f += noise(x * fr, y * fr) * amp; amp *= 0.5; fr *= 2; }
      const ridge = Math.exp(-Math.pow((x - 0.35 * y - 300) / 70, 2)) * 0.9;
      const river = Math.exp(-Math.pow((y - 120 - 40 * Math.sin(x / 60)) / 18, 2)) * 0.6;
      vals[y * w + x] = Math.max(0, f * 0.55 + ridge - river);
    }
    const [, hi] = HM.range(vals);
    for (let i = 0; i < vals.length; i++) vals[i] /= hi;
    loadData({ width: w, height: h, values: vals, normalized: true }, 'デモ地形', { offset: 60, scale: 240, cellSize: 4 },
      'デモ地形（作り物）: 60〜300 m、1マス 4 m');
  }

  // ---------- UI ----------
  $('btnOpen').onclick = () => $('fileInput').click();
  $('fileInput').onchange = (e) => { if (e.target.files.length) openFiles(e.target.files); e.target.value = ''; };
  $('btnDemo').onclick = demo;
  $('btnFit').onclick = fit;
  $('btnCrop').onclick = () => { if (st.H) setCropping(!st.cropping); };
  $('btnUncrop').onclick = uncrop;
  $('btnProfile').onclick = () => { if (st.H) setPicking(!st.picking); };
  $('btnProfileClose').onclick = () => { $('profileBox').hidden = true; st.pts = []; draw(); };
  $('btn3d').onclick = open3d;
  $('btn3dClose').onclick = () => { $('view3d').hidden = true; };
  $('btnApply').onclick = () => { if (!st.src) return; st.origin = st.origin || [0, 0]; buildHeights(); autoRange(); render(); if (st.three && !$('view3d').hidden) build3d(true); };
  $('btnAuto').onclick = () => { if (st.H) { autoRange(); render(); } };
  $('btnPng').onclick = () => {
    if (!st.img) return;
    const a = document.createElement('a');
    a.download = (st.name.replace(/\.[^.]+$/, '') || 'terrain') + '_shaded.png';
    a.href = st.img.toDataURL('image/png'); a.click();
  };
  for (const id of ['palette', 'cMin', 'cMax', 'bandStep', 'water', 'shade', 'shadeK', 'contour', 'contourStep', 'flipY', 'cellSize']) {
    $(id).addEventListener('change', () => { if (st.H) { render(); if (st.three && !$('view3d').hidden) build3d(false); } });
  }
  $('eye').addEventListener('change', () => { if (st.pts.length === 2) drawProfile(); });

  const vp = $('viewport');
  vp.addEventListener('dragover', (e) => { e.preventDefault(); vp.classList.add('dragover'); });
  vp.addEventListener('dragleave', () => vp.classList.remove('dragover'));
  vp.addEventListener('drop', (e) => { e.preventDefault(); vp.classList.remove('dragover'); if (e.dataTransfer.files.length) openFiles(e.dataTransfer.files); });
})();
