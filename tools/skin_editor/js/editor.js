// WT スキンエディタ本体。外部ライブラリなし、ブラウザだけで動く。
(function () {
  'use strict';
  const C = window.WTCodecs;
  const $ = id => document.getElementById(id);
  const MAX_UNDO = 30;

  // ---------------- 状態 ----------------
  const state = {
    doc: null,          // 編集中のテクスチャ
    tool: 'brush',
    zoom: 1, panX: 0, panY: 0,
    dir: null,          // File System Access のフォルダハンドル
    files: [],          // フォルダ内のファイル { path, name, handle, dirHandle, kind }
    spaceDown: false,
    rev: 0,             // 見た目が変わるたびに増える（3D表示の更新判定用）
  };
  let layerSeq = 1;

  // ---------------- ユーティリティ ----------------
  function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function ctx2d(c) { return c.getContext('2d', { willReadFrequently: false }); }
  function copyCanvas(src) { const c = makeCanvas(src.width, src.height); ctx2d(c).drawImage(src, 0, 0); return c; }
  function setStatus(msg, isError) { $('statusText').textContent = msg; $('status').classList.toggle('error', !!isError); }
  function hexToRgb(hex) { const v = parseInt(hex.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; }
  function rgbToHex(r, g, b) { return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join(''); }
  function baseName(name) { return name.replace(/\.[^.]+$/, ''); }
  function extOf(name) { const m = /\.([^.]+)$/.exec(name); return m ? m[1].toLowerCase() : ''; }
  function clampRect(r, w, h) {
    const x0 = Math.max(0, Math.floor(r.x0)), y0 = Math.max(0, Math.floor(r.y0));
    const x1 = Math.min(w, Math.ceil(r.x1)), y1 = Math.min(h, Math.ceil(r.y1));
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  }
  function download(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function isPow2(n) { return n > 0 && (n & (n - 1)) === 0; }

  // ---------------- ドキュメント ----------------
  // レイヤー: { id, name, type: 'raster'|'image', canvas, visible, opacity, blend,
  //             image 用: src(canvas), x, y, scale, rot(度), flip }
  function newLayer(doc, type, name) {
    const l = { id: layerSeq++, name, type, canvas: makeCanvas(doc.width, doc.height), visible: true, opacity: 1, blend: 'source-over' };
    l.canvas.dataset.layer = l.id;
    return l;
  }

  function createDoc(opts) {
    // opts: { name, width, height, rgba?(Uint8ClampedArray), fill?, hasAlpha, sourceFormat, fileRef? }
    const doc = {
      name: opts.name, width: opts.width, height: opts.height, layers: [], activeId: 0,
      alpha: makeCanvas(opts.width, opts.height), editAlpha: false, dirty: false,
      undo: [], redo: [], hasAlpha: opts.hasAlpha, sourceFormat: opts.sourceFormat || '', fileRef: opts.fileRef || null,
    };
    const base = newLayer(doc, 'raster', 'ベース');
    const bctx = ctx2d(base.canvas), actx = ctx2d(doc.alpha);
    if (opts.rgba) {
      const n = opts.width * opts.height;
      const rgb = new ImageData(opts.width, opts.height), al = new ImageData(opts.width, opts.height);
      for (let i = 0; i < n; i++) {
        const s = i * 4;
        rgb.data[s] = opts.rgba[s]; rgb.data[s + 1] = opts.rgba[s + 1]; rgb.data[s + 2] = opts.rgba[s + 2]; rgb.data[s + 3] = 255;
        const a = opts.rgba[s + 3];
        al.data[s] = al.data[s + 1] = al.data[s + 2] = a; al.data[s + 3] = 255;
      }
      bctx.putImageData(rgb, 0, 0); actx.putImageData(al, 0, 0);
    } else {
      bctx.fillStyle = opts.fill || '#808080'; bctx.fillRect(0, 0, opts.width, opts.height);
      actx.fillStyle = '#fff'; actx.fillRect(0, 0, opts.width, opts.height);
    }
    doc.layers.push(base);
    doc.activeId = base.id;
    return doc;
  }

  function activeLayer() { const d = state.doc; return d && d.layers.find(l => l.id === d.activeId); }

  // 合成（RGB）+ アルファチャンネル → RGBA
  function flatten() {
    const d = state.doc;
    const c = makeCanvas(d.width, d.height), x = ctx2d(c);
    x.fillStyle = '#000'; x.fillRect(0, 0, d.width, d.height);
    for (const l of d.layers) {
      if (!l.visible) continue;
      x.globalAlpha = l.opacity; x.globalCompositeOperation = l.blend;
      x.drawImage(l.canvas, 0, 0);
    }
    const img = x.getImageData(0, 0, d.width, d.height);
    const a = ctx2d(d.alpha).getImageData(0, 0, d.width, d.height).data;
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = a[i - 3];
    return { width: d.width, height: d.height, data: img.data };
  }

  // ---------------- 表示 ----------------
  const stage = $('stage'), viewport = $('viewport');
  let overlay = null, strokeCanvas = null;

  function rebuildStage() {
    const d = state.doc;
    stage.innerHTML = '';
    if (!d) { stage.style.display = 'none'; $('empty').style.display = ''; return; }
    $('empty').style.display = 'none';
    stage.style.display = 'block';
    stage.style.width = d.width + 'px'; stage.style.height = d.height + 'px';
    for (const l of d.layers) {
      stage.appendChild(l.canvas);
      if (strokeCanvas && strokeCanvas._after === l.id) stage.appendChild(strokeCanvas);
    }
    d.alpha.classList.add('alpha-view');
    stage.appendChild(d.alpha);
    if (!overlay || overlay.width !== d.width || overlay.height !== d.height) { overlay = makeCanvas(d.width, d.height); overlay.className = 'overlay'; }
    stage.appendChild(overlay);
    refreshLayerStyles();
  }

  function refreshLayerStyles() {
    const d = state.doc; if (!d) return;
    state.rev++;
    for (const l of d.layers) {
      l.canvas.style.display = l.visible ? '' : 'none';
      l.canvas.style.opacity = l.opacity;
      l.canvas.style.mixBlendMode = l.blend === 'source-over' ? 'normal' : l.blend;
    }
    d.alpha.style.display = d.editAlpha ? '' : 'none';
    d.alpha.style.opacity = $('alphaViewOpacity').value / 100;
  }

  function applyView() {
    stage.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
    stage.classList.toggle('pixelated', state.zoom >= 2);
    $('zoomLabel').textContent = state.doc ? Math.round(state.zoom * 100) + '%' : '';
    drawOverlay();
  }

  function zoomFit() {
    const d = state.doc; if (!d) return;
    const r = viewport.getBoundingClientRect();
    state.zoom = Math.min((r.width - 40) / d.width, (r.height - 40) / d.height);
    state.panX = (r.width - d.width * state.zoom) / 2; state.panY = (r.height - d.height * state.zoom) / 2;
    applyView();
  }
  function zoomAt(factor, cx, cy) {
    const nz = Math.min(32, Math.max(0.02, state.zoom * factor));
    state.panX = cx - (cx - state.panX) * nz / state.zoom;
    state.panY = cy - (cy - state.panY) * nz / state.zoom;
    state.zoom = nz; applyView();
  }

  function toDoc(e) {
    const r = viewport.getBoundingClientRect();
    return { x: (e.clientX - r.left - state.panX) / state.zoom, y: (e.clientY - r.top - state.panY) / state.zoom };
  }

  // ---------------- 画像レイヤー ----------------
  function imageCorners(l) {
    const w = l.src.width * l.scale, h = l.src.height * l.scale, a = l.rot * Math.PI / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([px, py]) => [l.x + px * cos - py * sin, l.y + px * sin + py * cos]);
  }
  function rotHandle(l) {
    const h = l.src.height * l.scale, a = l.rot * Math.PI / 180, off = h / 2 + 30 / state.zoom;
    return [l.x + off * Math.sin(a), l.y - off * Math.cos(a)];
  }
  function renderImageLayer(l) {
    state.rev++;
    const x = ctx2d(l.canvas);
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, l.canvas.width, l.canvas.height);
    x.translate(l.x, l.y); x.rotate(l.rot * Math.PI / 180); x.scale(l.scale * (l.flip ? -1 : 1), l.scale);
    x.imageSmoothingQuality = 'high';
    x.drawImage(l.src, -l.src.width / 2, -l.src.height / 2);
    x.setTransform(1, 0, 0, 1, 0, 0);
  }
  function addImageLayer(src, name) {
    const d = state.doc; if (!d) { setStatus('先にテクスチャを開いてください', true); return; }
    const l = newLayer(d, 'image', name || '画像');
    l.src = src; l.x = d.width / 2; l.y = d.height / 2; l.rot = 0; l.flip = false;
    l.scale = Math.min(1, (d.width * 0.5) / src.width, (d.height * 0.5) / src.height);
    renderImageLayer(l);
    insertLayerAboveActive(l, '画像を追加');
    setTool('move');
  }
  function imageProps(l) { return { x: l.x, y: l.y, scale: l.scale, rot: l.rot, flip: l.flip }; }

  // ---------------- 履歴 ----------------
  function pushUndo(entry) {
    const d = state.doc;
    state.rev++;
    d.undo.push(entry); if (d.undo.length > MAX_UNDO) d.undo.shift();
    d.redo = []; d.dirty = true; updateButtons();
  }
  function undo() { const d = state.doc; if (!d || !d.undo.length) return; const e = d.undo.pop(); e.undo(); d.redo.push(e); d.dirty = true; afterHistory(e); }
  function redo() { const d = state.doc; if (!d || !d.redo.length) return; const e = d.redo.pop(); e.redo(); d.undo.push(e); d.dirty = true; afterHistory(e); }
  function afterHistory(e) {
    state.rev++; setStatus((e.label || '操作') + ' を' + (state.doc.redo.includes(e) ? '元に戻しました' : 'やり直しました')); rebuildStage(); renderLayerList(); drawOverlay(); updateButtons(); }

  // ピクセル変更：開始時の全体コピーと終了時の差分矩形だけ保存
  function beginPixelEdit(target) { return { target, before: copyCanvas(target) }; }
  function endPixelEdit(pe, rect, label) {
    const r = clampRect(rect, pe.target.width, pe.target.height);
    if (!r) return;
    const before = ctx2d(pe.before).getImageData(r.x, r.y, r.w, r.h);
    const after = ctx2d(pe.target).getImageData(r.x, r.y, r.w, r.h);
    const t = pe.target;
    pushUndo({ label, undo: () => ctx2d(t).putImageData(before, r.x, r.y), redo: () => ctx2d(t).putImageData(after, r.x, r.y) });
    renderThumbs();
  }
  function structural(label, fn) {
    const d = state.doc;
    const before = { layers: d.layers.slice(), active: d.activeId };
    fn();
    const after = { layers: d.layers.slice(), active: d.activeId };
    pushUndo({ label, undo: () => { d.layers = before.layers.slice(); d.activeId = before.active; }, redo: () => { d.layers = after.layers.slice(); d.activeId = after.active; } });
    rebuildStage(); renderLayerList();
  }
  function insertLayerAboveActive(l, label) {
    structural(label, () => {
      const d = state.doc, i = d.layers.findIndex(x => x.id === d.activeId);
      d.layers.splice(i + 1, 0, l); d.activeId = l.id;
    });
  }

  // ---------------- 描画ツール ----------------
  function paintTarget() {
    const d = state.doc;
    if (d.editAlpha) return d.alpha;
    let l = activeLayer();
    if (!l || l.type !== 'raster') {
      l = newLayer(d, 'raster', 'ペイント ' + l.id);
      insertLayerAboveActive(l, 'レイヤー追加');
      setStatus('画像レイヤーには直接描けないので、新しいペイントレイヤーを作りました');
    }
    return l.canvas;
  }
  function paintColor() {
    if (state.doc.editAlpha) { const g = +$('optGray').value; return `rgb(${g},${g},${g})`; }
    return $('optColor').value;
  }

  let stampCache = null;
  function getStamp(size, hard, color) {
    const key = size + '|' + hard + '|' + color;
    if (stampCache && stampCache.key === key) return stampCache.c;
    const r = size / 2, s = Math.ceil(size) + 2, c = makeCanvas(s, s), x = ctx2d(c);
    const g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, r);
    const h = Math.min(0.99, hard / 100);
    const [cr, cg, cb] = color.startsWith('#') ? hexToRgb(color) : color.match(/\d+/g).map(Number);
    g.addColorStop(0, `rgba(${cr},${cg},${cb},1)`); g.addColorStop(h, `rgba(${cr},${cg},${cb},1)`); g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
    x.fillStyle = g; x.beginPath(); x.arc(s / 2, s / 2, r, 0, Math.PI * 2); x.fill();
    stampCache = { key, c };
    return c;
  }

  let op = null; // 進行中の操作

  function startBrush(p, erase) {
    const d = state.doc;
    const target = paintTarget();
    const size = +$('optSize').value, hard = +$('optHard').value, opacity = $('optOpacity').value / 100;
    const alphaErase = erase && d.editAlpha;
    const color = alphaErase ? 'rgb(0,0,0)' : (erase ? '#000000' : paintColor());
    const pe = beginPixelEdit(target);
    const o = { kind: 'brush', erase: erase && !d.editAlpha, target, pe, size, opacity, last: p, stamp: getStamp(size, hard, color),
      rect: { x0: p.x, y0: p.y, x1: p.x, y1: p.y } };
    if (!o.erase) {
      // ストロークは別キャンバスに描き、最後に不透明度をかけて合成する（重ね塗りで濃くならないように）
      strokeCanvas = makeCanvas(d.width, d.height); strokeCanvas.className = 'stroke';
      strokeCanvas.style.opacity = opacity;
      const layer = d.layers.find(l => l.canvas === target);
      strokeCanvas._after = layer ? layer.id : null;
      if (target === d.alpha) { stage.insertBefore(strokeCanvas, overlay); }
      else rebuildStage();
      o.sctx = ctx2d(strokeCanvas);
    }
    op = o;
    stampAt(p);
  }
  function stampAt(p) {
    const o = op, s = o.stamp, half = s.width / 2;
    state.rev++;
    if (o.erase) {
      const x = ctx2d(o.target);
      x.globalCompositeOperation = 'destination-out'; x.globalAlpha = o.opacity;
      x.drawImage(s, p.x - half, p.y - half);
      x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1;
    } else o.sctx.drawImage(s, p.x - half, p.y - half);
    o.rect.x0 = Math.min(o.rect.x0, p.x - half); o.rect.y0 = Math.min(o.rect.y0, p.y - half);
    o.rect.x1 = Math.max(o.rect.x1, p.x + half); o.rect.y1 = Math.max(o.rect.y1, p.y + half);
  }
  function moveBrush(p) {
    const o = op, dx = p.x - o.last.x, dy = p.y - o.last.y, dist = Math.hypot(dx, dy);
    const spacing = Math.max(0.5, o.size * 0.12);
    if (dist < spacing) return;
    const n = Math.floor(dist / spacing);
    for (let i = 1; i <= n; i++) stampAt({ x: o.last.x + dx * i / n, y: o.last.y + dy * i / n });
    o.last = p;
  }
  function endBrush(o) {
    if (!o.erase) {
      const x = ctx2d(o.target);
      x.globalAlpha = o.opacity; x.drawImage(strokeCanvas, 0, 0); x.globalAlpha = 1;
      strokeCanvas.remove(); strokeCanvas = null;
    }
    endPixelEdit(o.pe, o.rect, o.erase ? '消しゴム' : 'ブラシ');
  }

  function shapePath(x, kind, a, b, shift) {
    let { x: x0, y: y0 } = a, { x: x1, y: y1 } = b;
    if (shift) {
      if (kind === 'line') {
        const ang = Math.round(Math.atan2(y1 - y0, x1 - x0) / (Math.PI / 4)) * Math.PI / 4, len = Math.hypot(x1 - x0, y1 - y0);
        x1 = x0 + Math.cos(ang) * len; y1 = y0 + Math.sin(ang) * len;
      } else {
        const s = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
        x1 = x0 + Math.sign(x1 - x0 || 1) * s; y1 = y0 + Math.sign(y1 - y0 || 1) * s;
      }
    }
    x.beginPath();
    if (kind === 'rect') x.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    else if (kind === 'ellipse') x.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
    else { x.moveTo(x0, y0); x.lineTo(x1, y1); }
    return { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) };
  }
  function drawShape(x, o, b) {
    const d = state.doc, mode = o.kind === 'line' ? 'stroke' : $('optFill').value, lw = +$('optLineW').value;
    const gray = d.editAlpha ? paintColor() : null;
    x.save();
    x.globalAlpha = $('optOpacity').value / 100;
    x.lineWidth = lw; x.lineJoin = 'round'; x.lineCap = 'round';
    x.fillStyle = gray || $('optColor').value;
    x.strokeStyle = gray || (o.kind === 'line' ? $('optColor').value : $('optStroke').value);
    const r = shapePath(x, o.kind, o.start, b, o.shift);
    if (mode !== 'stroke') x.fill();
    if (mode !== 'fill') x.stroke();
    x.restore();
    return { x0: r.x0 - lw, y0: r.y0 - lw, x1: r.x1 + lw, y1: r.y1 + lw };
  }

  function makeTextImage() {
    const text = $('optText').value || 'Text', size = +$('optFontSize').value, font = $('optFont').value, sw = +$('optTextStroke').value;
    const f = `${size}px ${font}`;
    const m = ctx2d(makeCanvas(1, 1)); m.font = f;
    const w = Math.ceil(m.measureText(text).width + sw * 2 + 4), h = Math.ceil(size * 1.3 + sw * 2);
    const c = makeCanvas(Math.max(1, w), Math.max(1, h)), x = ctx2d(c);
    x.font = f; x.textBaseline = 'middle'; x.lineJoin = 'round';
    if (sw > 0) { x.lineWidth = sw * 2; x.strokeStyle = $('optStroke').value; x.strokeText(text, sw + 2, h / 2); }
    x.fillStyle = $('optColor').value; x.fillText(text, sw + 2, h / 2);
    return { c, text };
  }

  function pickColor(p) {
    const d = state.doc, x0 = Math.floor(p.x), y0 = Math.floor(p.y);
    if (x0 < 0 || y0 < 0 || x0 >= d.width || y0 >= d.height) return;
    if (d.editAlpha) {
      const v = ctx2d(d.alpha).getImageData(x0, y0, 1, 1).data[0];
      $('optGray').value = v; $('optGrayOut').textContent = v; setStatus('アルファ値 ' + v); return;
    }
    const c = makeCanvas(1, 1), x = ctx2d(c);
    x.fillStyle = '#000'; x.fillRect(0, 0, 1, 1);
    for (const l of d.layers) { if (!l.visible) continue; x.globalAlpha = l.opacity; x.globalCompositeOperation = l.blend; x.drawImage(l.canvas, x0, y0, 1, 1, 0, 0, 1, 1); }
    const v = x.getImageData(0, 0, 1, 1).data;
    $('optColor').value = rgbToHex(v[0], v[1], v[2]); setStatus('色 ' + rgbToHex(v[0], v[1], v[2]));
  }

  // ---------------- オーバーレイ（ガイド） ----------------
  function drawOverlay(preview) {
    if (!overlay || !state.doc) return;
    const x = ctx2d(overlay);
    x.clearRect(0, 0, overlay.width, overlay.height);
    if (state.showGrid) drawGridGuide(x);
    if (preview) preview(x);
    const l = activeLayer();
    if (state.tool === 'move' && l && l.type === 'image' && l.visible && !state.doc.editAlpha) {
      const cs = imageCorners(l), z = state.zoom, hs = 6 / z;
      x.save(); x.lineWidth = 1.5 / z; x.strokeStyle = '#d9a441'; x.fillStyle = '#fff';
      x.beginPath(); cs.forEach(([px, py], i) => i ? x.lineTo(px, py) : x.moveTo(px, py)); x.closePath(); x.stroke();
      const top = [(cs[0][0] + cs[1][0]) / 2, (cs[0][1] + cs[1][1]) / 2], rh = rotHandle(l);
      x.beginPath(); x.moveTo(top[0], top[1]); x.lineTo(rh[0], rh[1]); x.stroke();
      for (const [px, py] of cs) { x.fillRect(px - hs, py - hs, hs * 2, hs * 2); x.strokeRect(px - hs, py - hs, hs * 2, hs * 2); }
      x.beginPath(); x.arc(rh[0], rh[1], hs, 0, Math.PI * 2); x.fill(); x.stroke();
      x.restore();
    }
  }

  // ---------------- ポインタ操作 ----------------
  viewport.addEventListener('pointerdown', e => {
    if (!state.doc) return;
    viewport.focus();
    const p = toDoc(e);
    const tool = (e.button === 1 || state.spaceDown) ? 'hand' : state.tool;
    if (e.button !== 0 && e.button !== 1) return;
    viewport.setPointerCapture(e.pointerId);
    if (tool === 'hand') { op = { kind: 'pan', sx: e.clientX, sy: e.clientY, px: state.panX, py: state.panY }; return; }
    if (tool === 'brush' || tool === 'eraser') { startBrush(p, tool === 'eraser'); return; }
    if (tool === 'picker') { pickColor(p); return; }
    if (tool === 'rect' || tool === 'ellipse' || tool === 'line') { op = { kind: tool, start: p, shift: e.shiftKey }; return; }
    if (tool === 'text') {
      if (state.doc.editAlpha) { setStatus('文字はアルファ編集中には置けません', true); return; }
      const t = makeTextImage(); addImageLayer(t.c, '文字: ' + t.text);
      const l = activeLayer(); l.scale = 1; l.x = p.x; l.y = p.y; renderImageLayer(l); renderThumbs(); drawOverlay();
      return;
    }
    if (tool === 'move') {
      const l = activeLayer();
      if (!l || state.doc.editAlpha) return;
      if (l.type === 'image') {
        const z = state.zoom, tol = 10 / z, cs = imageCorners(l), rh = rotHandle(l);
        let mode = 'move';
        if (Math.hypot(p.x - rh[0], p.y - rh[1]) < tol) mode = 'rotate';
        else if (cs.some(([cx, cy]) => Math.hypot(p.x - cx, p.y - cy) < tol)) mode = 'scale';
        op = { kind: 'img-' + mode, layer: l, start: p, before: imageProps(l), dist0: Math.hypot(p.x - l.x, p.y - l.y) || 1,
          ang0: Math.atan2(p.y - l.y, p.x - l.x) };
      } else {
        op = { kind: 'raster-move', layer: l, start: p, pe: beginPixelEdit(l.canvas) };
      }
    }
  });

  viewport.addEventListener('pointermove', e => {
    if (!state.doc) return;
    const p = toDoc(e);
    $('cursorPos').textContent = (p.x >= 0 && p.y >= 0 && p.x < state.doc.width && p.y < state.doc.height) ? `${Math.floor(p.x)}, ${Math.floor(p.y)}` : '';
    if (!op) return;
    if (op.kind === 'pan') { state.panX = op.px + e.clientX - op.sx; state.panY = op.py + e.clientY - op.sy; applyView(); return; }
    if (op.kind === 'brush') { moveBrush(p); return; }
    if (op.kind === 'rect' || op.kind === 'ellipse' || op.kind === 'line') {
      op.shift = e.shiftKey; op.end = p;
      drawOverlay(x => drawShape(x, op, p));
      return;
    }
    if (op.kind === 'raster-move') {
      op.dx = p.x - op.start.x; op.dy = p.y - op.start.y;
      op.layer.canvas.style.transform = `translate(${op.dx}px, ${op.dy}px)`;
      return;
    }
    if (op.kind.startsWith('img-')) {
      const l = op.layer, b = op.before;
      if (op.kind === 'img-move') { l.x = b.x + p.x - op.start.x; l.y = b.y + p.y - op.start.y; }
      else if (op.kind === 'img-scale') { l.scale = Math.max(0.01, b.scale * Math.hypot(p.x - b.x, p.y - b.y) / op.dist0); }
      else {
        let r = b.rot + (Math.atan2(p.y - b.y, p.x - b.x) - op.ang0) * 180 / Math.PI;
        if (e.shiftKey) r = Math.round(r / 15) * 15;
        l.rot = ((r % 360) + 540) % 360 - 180;
      }
      renderImageLayer(l); drawOverlay(); renderLayerProps();
    }
  });

  function endPointer() {
    if (!op) return;
    const o = op; op = null;
    if (o.kind === 'brush') endBrush(o);
    else if (o.kind === 'rect' || o.kind === 'ellipse' || o.kind === 'line') {
      if (o.end && Math.hypot(o.end.x - o.start.x, o.end.y - o.start.y) > 1) {
        const target = paintTarget(), pe = beginPixelEdit(target);
        const r = drawShape(ctx2d(target), o, o.end);
        endPixelEdit(pe, r, { rect: '矩形', ellipse: '楕円', line: '直線' }[o.kind]);
      }
      drawOverlay();
    } else if (o.kind === 'raster-move') {
      const c = o.layer.canvas; c.style.transform = '';
      if (o.dx || o.dy) {
        const x = ctx2d(c);
        x.clearRect(0, 0, c.width, c.height); x.drawImage(o.pe.before, Math.round(o.dx), Math.round(o.dy));
        endPixelEdit(o.pe, { x0: 0, y0: 0, x1: c.width, y1: c.height }, '移動');
      }
    } else if (o.kind.startsWith('img-')) {
      const l = o.layer, before = o.before, after = imageProps(l);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        pushUndo({ label: '画像の変形', undo: () => { Object.assign(l, before); renderImageLayer(l); }, redo: () => { Object.assign(l, after); renderImageLayer(l); } });
        renderThumbs();
      }
    }
  }
  viewport.addEventListener('pointerup', endPointer);
  viewport.addEventListener('pointercancel', endPointer);
  viewport.addEventListener('wheel', e => {
    if (!state.doc) return;
    e.preventDefault();
    const r = viewport.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  // ---------------- ツール切替 ----------------
  function setTool(t) {
    state.tool = t;
    document.querySelectorAll('#tools button').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
    document.querySelectorAll('#options .opt').forEach(o => {
      const show = o.dataset.for.split(' ').includes(t);
      const alphaOnly = o.classList.contains('alpha-only');
      const editAlpha = state.doc && state.doc.editAlpha;
      const colorOpt = o.querySelector('#optColor, #optStroke');
      o.classList.toggle('show', show && (alphaOnly ? !!editAlpha : !(editAlpha && colorOpt && t !== 'text')));
    });
    viewport.style.cursor = t === 'hand' ? 'grab' : t === 'move' ? 'move' : 'crosshair';
    drawOverlay();
  }
  document.querySelectorAll('#tools button').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
  for (const id of ['optSize', 'optHard', 'optOpacity', 'optGray']) $(id).addEventListener('input', () => { $(id + 'Out').textContent = $(id).value; });

  // ---------------- レイヤーパネル ----------------
  function renderLayerList() {
    const ul = $('layerList'); ul.innerHTML = '';
    const d = state.doc; if (!d) { $('layerProps').innerHTML = ''; return; }
    for (const l of d.layers.slice().reverse()) {
      const li = document.createElement('li');
      li.classList.toggle('active', l.id === d.activeId);
      const vis = document.createElement('button'); vis.className = 'vis'; vis.textContent = l.visible ? '👁' : '—'; vis.title = '表示切替';
      vis.onclick = ev => { ev.stopPropagation(); l.visible = !l.visible; refreshLayerStyles(); renderLayerList(); drawOverlay(); d.dirty = true; };
      const th = makeCanvas(36, 36); th.dataset.thumb = l.id;
      const name = document.createElement('span'); name.className = 'name'; name.textContent = l.name; name.title = 'ダブルクリックで名前変更';
      const kind = document.createElement('span'); kind.className = 'kind'; kind.textContent = l.type === 'image' ? '画像' : '';
      li.append(vis, th, name, kind);
      li.onclick = () => { d.activeId = l.id; renderLayerList(); drawOverlay(); };
      name.ondblclick = () => {
        const inp = document.createElement('input'); inp.type = 'text'; inp.value = l.name; name.replaceWith(inp); inp.focus(); inp.select();
        const done = () => { l.name = inp.value || l.name; renderLayerList(); };
        inp.onblur = done; inp.onkeydown = ev => { if (ev.key === 'Enter') inp.blur(); ev.stopPropagation(); };
      };
      ul.appendChild(li);
    }
    renderThumbs(); renderLayerProps(); updateButtons();
  }
  function renderThumbs() {
    const d = state.doc; if (!d) return;
    document.querySelectorAll('#layerList canvas[data-thumb]').forEach(th => {
      const l = d.layers.find(x => x.id === +th.dataset.thumb); if (!l) return;
      const x = ctx2d(th); x.clearRect(0, 0, 36, 36); x.drawImage(l.canvas, 0, 0, 36, 36);
    });
  }
  function renderLayerProps() {
    const box = $('layerProps'), l = activeLayer();
    if (!l) { box.innerHTML = ''; return; }
    const blends = [['source-over', '通常'], ['multiply', '乗算'], ['screen', 'スクリーン'], ['overlay', 'オーバーレイ'], ['soft-light', 'ソフトライト'], ['darken', '比較(暗)'], ['lighten', '比較(明)']];
    let html = `<label>不透明度 <input type="range" id="lpOpacity" min="0" max="100" value="${Math.round(l.opacity * 100)}"></label>
      <label>描画モード <select id="lpBlend">${blends.map(([v, t]) => `<option value="${v}"${v === l.blend ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
    if (l.type === 'image') {
      html += `<label>X <input type="number" id="lpX" value="${Math.round(l.x)}"></label>
        <label>Y <input type="number" id="lpY" value="${Math.round(l.y)}"></label>
        <label>拡大率 % <input type="number" id="lpScale" step="1" value="${Math.round(l.scale * 1000) / 10}"></label>
        <label>回転 ° <input type="number" id="lpRot" step="1" value="${Math.round(l.rot * 10) / 10}"></label>
        <div class="row"><button id="lpFlip">左右反転</button><button id="lpFit">全面に合わせる</button><button id="lpRaster" title="ペイントできる普通のレイヤーに変換">ラスタライズ</button></div>`;
    }
    box.innerHTML = html;
    const d = state.doc;
    let opBefore = null;
    $('lpOpacity').onpointerdown = () => { opBefore = l.opacity; };
    $('lpOpacity').oninput = e => { l.opacity = e.target.value / 100; refreshLayerStyles(); };
    $('lpOpacity').onchange = () => {
      const b = opBefore ?? l.opacity, a = l.opacity;
      if (b !== a) pushUndo({ label: '不透明度', undo: () => { l.opacity = b; }, redo: () => { l.opacity = a; } });
    };
    $('lpBlend').onchange = e => {
      const b = l.blend, a = e.target.value; l.blend = a; refreshLayerStyles();
      pushUndo({ label: '描画モード', undo: () => { l.blend = b; }, redo: () => { l.blend = a; } });
    };
    if (l.type === 'image') {
      const apply = (fn, label) => {
        const b = imageProps(l); fn(); const a = imageProps(l); renderImageLayer(l); drawOverlay(); renderThumbs();
        pushUndo({ label, undo: () => { Object.assign(l, b); renderImageLayer(l); }, redo: () => { Object.assign(l, a); renderImageLayer(l); } });
      };
      $('lpX').onchange = e => apply(() => { l.x = +e.target.value; }, '画像の移動');
      $('lpY').onchange = e => apply(() => { l.y = +e.target.value; }, '画像の移動');
      $('lpScale').onchange = e => apply(() => { l.scale = Math.max(0.01, e.target.value / 100); }, '画像の拡縮');
      $('lpRot').onchange = e => apply(() => { l.rot = +e.target.value; }, '画像の回転');
      $('lpFlip').onclick = () => { apply(() => { l.flip = !l.flip; }, '左右反転'); };
      $('lpFit').onclick = () => { apply(() => { l.x = d.width / 2; l.y = d.height / 2; l.rot = 0; l.scale = Math.max(d.width / l.src.width, d.height / l.src.height); }, '全面に合わせる'); renderLayerProps(); };
      $('lpRaster').onclick = () => {
        const before = { type: l.type, name: l.name };
        pushUndo({ label: 'ラスタライズ', undo: () => { l.type = before.type; renderImageLayer(l); }, redo: () => { l.type = 'raster'; } });
        l.type = 'raster'; renderLayerList(); drawOverlay();
      };
    }
  }

  $('btnAddLayer').onclick = () => { const d = state.doc; if (!d) return; insertLayerAboveActive(newLayer(d, 'raster', 'ペイント ' + layerSeq), 'レイヤー追加'); };
  $('btnAddImage').onclick = () => { if (state.doc) $('imageInput').click(); };
  $('btnDelLayer').onclick = () => {
    const d = state.doc; if (!d || d.layers.length <= 1) { setStatus('最後のレイヤーは消せません', true); return; }
    structural('レイヤー削除', () => {
      const i = d.layers.findIndex(l => l.id === d.activeId);
      d.layers.splice(i, 1); d.activeId = d.layers[Math.max(0, i - 1)].id;
    });
  };
  function moveLayer(delta) {
    const d = state.doc; if (!d) return;
    const i = d.layers.findIndex(l => l.id === d.activeId), j = i + delta;
    if (j < 0 || j >= d.layers.length) return;
    structural('レイヤー順', () => { const [l] = d.layers.splice(i, 1); d.layers.splice(j, 0, l); });
  }
  $('btnLayerUp').onclick = () => moveLayer(1);
  $('btnLayerDown').onclick = () => moveLayer(-1);

  // ---------------- アルファ ----------------
  function setEditAlpha(on) {
    const d = state.doc; if (!d) return;
    d.editAlpha = on; $('chkEditAlpha').checked = on;
    refreshLayerStyles(); setTool(state.tool);
    setStatus(on ? 'アルファチャンネルを編集中（グレーで描画）' : 'カラーを編集中');
  }
  $('chkEditAlpha').onchange = e => setEditAlpha(e.target.checked);
  $('alphaViewOpacity').oninput = refreshLayerStyles;
  function fillAlpha(v) {
    const d = state.doc; if (!d) return;
    const pe = beginPixelEdit(d.alpha), x = ctx2d(d.alpha);
    x.fillStyle = `rgb(${v},${v},${v})`; x.fillRect(0, 0, d.width, d.height);
    endPixelEdit(pe, { x0: 0, y0: 0, x1: d.width, y1: d.height }, 'アルファを ' + v + ' で塗りつぶし');
  }
  $('btnAlphaFill255').onclick = () => fillAlpha(255);
  $('btnAlphaFill0').onclick = () => fillAlpha(0);

  // ---------------- 開く ----------------
  function confirmDiscard() {
    return !state.doc || !state.doc.dirty || window.confirm('「' + state.doc.name + '」の変更が保存されていません。破棄しますか？');
  }
  function loadDoc(doc) {
    state.doc = doc; op = null; strokeCanvas = null; state.rev++;
    rebuildStage(); renderLayerList(); zoomFit(); setTool(state.tool);
    $('chkEditAlpha').checked = false;
    const warn = (!isPow2(doc.width) || doc.width !== doc.height) ? '（注意: 正方形かつ2の累乗ではありません）' : '';
    $('docInfo').textContent = `${doc.name}  ${doc.width}×${doc.height}  ${doc.sourceFormat}${doc.hasAlpha === false ? '・アルファなし' : ''} ${warn}`;
    renderFileList(); updateButtons();
  }
  async function openTextureBuffer(name, buf, fileRef) {
    try {
      const img = C.decodeAny(name, buf);
      loadDoc(createDoc({ name, width: img.width, height: img.height, rgba: img.data, hasAlpha: img.hasAlpha, sourceFormat: img.format, fileRef }));
      setStatus('開きました: ' + name + (img.hasAlpha ? '' : '（元ファイルにアルファがないため、アルファは255で始めます）'));
    } catch (err) { console.error(err); setStatus(err.message, true); }
  }
  async function fileToImageCanvas(file) {
    const ext = extOf(file.name);
    if (ext === 'tga' || ext === 'dds') {
      const img = C.decodeAny(file.name, await file.arrayBuffer());
      const c = makeCanvas(img.width, img.height); ctx2d(c).putImageData(new ImageData(img.data, img.width, img.height), 0, 0); return c;
    }
    const bmp = await createImageBitmap(file);
    const c = makeCanvas(bmp.width, bmp.height); ctx2d(c).drawImage(bmp, 0, 0); return c;
  }

  $('btnOpenFile').onclick = () => { if (confirmDiscard()) $('fileInput').click(); };
  $('fileInput').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    await openTextureBuffer(f.name, await f.arrayBuffer(), null);
  };
  $('imageInput').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { addImageLayer(await fileToImageCanvas(f), f.name); } catch (err) { setStatus('画像を読めませんでした: ' + err.message, true); }
  };
  $('btnNew').onclick = () => { if (confirmDiscard()) $('dlgNew').showModal(); };
  $('dlgNew').addEventListener('close', () => {
    if ($('dlgNew').returnValue !== 'ok') return;
    const s = +$('newSize').value;
    loadDoc(createDoc({ name: ($('newName').value || 'new_texture') + '.dds', width: s, height: s, fill: $('newColor').value, hasAlpha: true, sourceFormat: '新規' }));
    state.doc.dirty = true;
  });

  // ドロップ：テクスチャが無ければ開く、あれば画像レイヤーとして追加（TGA/DDS は Shift で開く）
  viewport.addEventListener('dragover', e => { e.preventDefault(); viewport.classList.add('drop'); });
  viewport.addEventListener('dragleave', () => viewport.classList.remove('drop'));
  viewport.addEventListener('drop', async e => {
    e.preventDefault(); viewport.classList.remove('drop');
    const f = e.dataTransfer.files[0]; if (!f) return;
    const ext = extOf(f.name);
    if ((!state.doc || e.shiftKey) && (ext === 'tga' || ext === 'dds')) { if (confirmDiscard()) await openTextureBuffer(f.name, await f.arrayBuffer(), null); return; }
    if (!state.doc) { setStatus('先にテクスチャ（TGA / DDS）を開いてください', true); return; }
    try { addImageLayer(await fileToImageCanvas(f), f.name); } catch (err) { setStatus('画像を読めませんでした: ' + err.message, true); }
  });
  // クリップボードから貼り付け
  window.addEventListener('paste', async e => {
    if (!state.doc || e.target.closest('input, textarea')) return;
    const item = [...e.clipboardData.items].find(i => i.type.startsWith('image/'));
    if (!item) return;
    e.preventDefault();
    try { addImageLayer(await fileToImageCanvas(item.getAsFile()), '貼り付け画像'); } catch (err) { setStatus('貼り付けに失敗しました: ' + err.message, true); }
  });

  // ---------------- フォルダ（File System Access API） ----------------
  async function scanDir(dir, prefix, depth, out) {
    for await (const [name, h] of dir.entries()) {
      if (out.length > 1000) break;
      if (h.kind === 'directory') { if (depth < 3) await scanDir(h, prefix + name + '/', depth + 1, out); continue; }
      const ext = extOf(name);
      if (['tga', 'dds', 'blk'].includes(ext)) out.push({ path: prefix + name, name, handle: h, dirHandle: dir, kind: ext });
    }
    return out;
  }
  async function refreshFolder() {
    if (!state.dir) return;
    state.files = (await scanDir(state.dir, '', 0, [])).sort((a, b) => a.path.localeCompare(b.path));
    state.folderRev = (state.folderRev || 0) + 1;
    renderFileList();
  }
  function renderFileList() {
    $('filesPanel').hidden = !state.dir;
    if (!state.dir) return;
    $('folderName').textContent = state.dir.name;
    const ul = $('fileList'); ul.innerHTML = '';
    if (!state.files.length) { ul.innerHTML = '<li class="dim">TGA / DDS / blk がありません</li>'; return; }
    const cur = state.doc && state.doc.fileRef;
    for (const f of state.files) {
      const li = document.createElement('li');
      li.innerHTML = `<span></span><small>${f.kind.toUpperCase()}</small>`;
      li.firstChild.textContent = f.path;
      if (cur && cur.handle === f.handle) li.classList.add('current');
      li.onclick = async () => {
        if (f.kind === 'blk') { openBlkDialog(f); return; }
        if (!confirmDiscard()) return;
        const file = await f.handle.getFile();
        await openTextureBuffer(f.name, await file.arrayBuffer(), f);
      };
      ul.appendChild(li);
    }
  }
  $('btnOpenFolder').onclick = async () => {
    if (!window.showDirectoryPicker) { setStatus('このブラウザはフォルダの直接編集に対応していません（Chrome / Edge で開いてください）。「ファイルを開く」と「書き出し」は使えます。', true); return; }
    try {
      state.dir = await window.showDirectoryPicker({ id: 'wt-userskins', mode: 'readwrite' });
      await refreshFolder();
      setStatus('フォルダを開きました: ' + state.dir.name + '（' + state.files.length + ' ファイル）');
    } catch (err) { if (err.name !== 'AbortError') setStatus('フォルダを開けませんでした: ' + err.message, true); }
  };

  async function writeFile(dirHandle, name, data) {
    const fh = await dirHandle.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(data); await w.close();
    return fh;
  }

  // ---------------- 書き出し・保存 ----------------
  let exportMode = 'download';
  function encodeCurrent(fmt, mips) {
    const img = flatten();
    if (fmt === 'tga') return { data: C.encodeTGA(img), ext: 'tga' };
    if (fmt === 'png') {
      const c = makeCanvas(img.width, img.height); ctx2d(c).putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
      return new Promise(res => c.toBlob(b => res({ data: b, ext: 'png' }), 'image/png'));
    }
    const format = { 'dds-dxt5': 'DXT5', 'dds-dxt1': 'DXT1', 'dds-rgba': 'RGBA8' }[fmt];
    return { data: C.encodeDDS(img, { format, mipmaps: mips === 'all' ? true : +mips }), ext: 'dds' };
  }
  function openExport(mode) {
    const d = state.doc; if (!d) return;
    exportMode = mode;
    $('dlgExportTitle').textContent = mode === 'save' ? 'フォルダに保存' : '書き出し（ダウンロード）';
    const ext = extOf(d.name);
    if (!$('expFormat').dataset.touched) $('expFormat').value = ext === 'tga' ? 'tga' : 'dds-dxt5';
    $('expFormat').querySelector('option[value=png]').disabled = mode === 'save';
    if (mode === 'save' && $('expFormat').value === 'png') $('expFormat').value = 'dds-dxt5';
    updateExpName();
    $('dlgExport').showModal();
  }
  function updateExpName() {
    const d = state.doc, fmt = $('expFormat').value, ext = fmt === 'tga' ? 'tga' : fmt === 'png' ? 'png' : 'dds';
    $('expName').value = baseName(d.name) + '.' + ext;
    $('expMips').disabled = !fmt.startsWith('dds');
    let note = '';
    if (exportMode === 'save') {
      const same = $('expName').value === d.name;
      note = same ? '元のファイルを上書きします。' : `「${$('expName').value}」を同じフォルダに作ります。元の「${d.name}」は残します。同じフォルダの blk にある「${d.name}」の記述を新しい名前に書き換えます。`;
    }
    if (fmt === 'dds-dxt1') note += ' DXT1 はアルファを保存しません。';
    if (fmt === 'png') note += ' PNG はゲームの読み込み対象として公式Wikiに記載がありません。確認用です。';
    $('expNote').textContent = note.trim();
  }
  $('expFormat').onchange = () => { $('expFormat').dataset.touched = '1'; updateExpName(); };
  $('btnExport').onclick = () => openExport('download');
  $('btnSave').onclick = () => openExport('save');
  $('dlgExport').addEventListener('close', async () => {
    if ($('dlgExport').returnValue !== 'ok') return;
    const d = state.doc, name = $('expName').value.trim() || d.name;
    setStatus('エンコード中…');
    await new Promise(r => setTimeout(r, 20));
    try {
      const t0 = performance.now();
      const res = await encodeCurrent($('expFormat').value, $('expMips').value);
      const size = res.data.byteLength ?? res.data.size;
      if (exportMode === 'download') { download(name, res.data); d.dirty = false; setStatus(`書き出しました: ${name}（${(size / 1048576).toFixed(2)} MB、${Math.round(performance.now() - t0)} ms）`); return; }
      const dirH = d.fileRef ? d.fileRef.dirHandle : state.dir;
      const fh = await writeFile(dirH, name, res.data);
      let msg = `保存しました: ${name}（${(size / 1048576).toFixed(2)} MB）`;
      if (d.fileRef && name !== d.name) msg += await renameInBlks(dirH, d.name, name);
      d.name = name; d.fileRef = { path: (d.fileRef ? d.fileRef.path.replace(/[^/]*$/, '') : '') + name, name, handle: fh, dirHandle: dirH, kind: res.ext };
      d.dirty = false;
      await refreshFolder();
      const f = state.files.find(x => x.dirHandle === dirH && x.name === name); if (f) d.fileRef = f;
      renderFileList(); setStatus(msg);
    } catch (err) { console.error(err); setStatus('保存に失敗しました: ' + err.message, true); }
  });

  async function renameInBlks(dirH, oldName, newName) {
    const changed = [];
    for await (const [n, h] of dirH.entries()) {
      if (h.kind !== 'file' || extOf(n) !== 'blk') continue;
      const text = await (await h.getFile()).text();
      // to:t="..." の値の末尾が旧ファイル名に一致するものだけ置き換える（大文字小文字は区別）
      const re = new RegExp('(to:t\\s*=\\s*"(?:[^"]*[\\\\/])?)' + oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"', 'g');
      const next = text.replace(re, (m, pre) => pre + newName + '"');
      if (next !== text) { await writeFile(dirH, n, next); changed.push(n); }
    }
    return changed.length ? ` / blk を更新: ${changed.join(', ')}` : ' / blk に該当する記述はありませんでした';
  }

  // ---------------- blk ----------------
  let blkFile = null;
  async function openBlkDialog(f) {
    const blks = state.files.filter(x => x.kind === 'blk');
    blkFile = f || blks[0] || null;
    $('blkPicker').innerHTML = '';
    if (blks.length > 1) {
      const sel = document.createElement('select');
      blks.forEach((b, i) => { const o = document.createElement('option'); o.value = i; o.textContent = b.path; if (b === blkFile) o.selected = true; sel.appendChild(o); });
      sel.onchange = async () => { blkFile = blks[+sel.value]; await loadBlkText(); };
      $('blkPicker').appendChild(sel);
    }
    await loadBlkText();
    $('btnBlkSave').disabled = !state.dir;
    $('dlgBlk').showModal();
  }
  async function loadBlkText() {
    $('blkFileName').textContent = blkFile ? blkFile.path : '（フォルダ未選択）';
    $('blkText').value = blkFile ? await (await blkFile.handle.getFile()).text() : ($('blkText').value || 'name:t="user"\n');
    if (blkFile && !$('blkVehicle').value) $('blkVehicle').value = baseName(blkFile.name);
    $('blkNote').textContent = '';
  }
  $('btnBlk').onclick = () => openBlkDialog(null);
  $('btnBlkGen').onclick = () => {
    // 同じ名前の TGA と DDS があれば DDS を優先
    const byBase = new Map();
    for (const f of state.files.filter(f => f.kind !== 'blk')) {
      const k = baseName(f.path), prev = byBase.get(k);
      if (!prev || (f.kind === 'dds' && prev.endsWith('.tga'))) byBase.set(k, f.path);
    }
    if (state.doc && !byBase.has(baseName(state.doc.name))) byBase.set(baseName(state.doc.name), baseName(state.doc.name) + '.dds');
    const tex = [...byBase.values()];
    let s = 'name:t="user"\n';
    for (const t of tex) {
      const b = baseName(t.split('/').pop());
      if (/_n$/i.test(b) || /camo/i.test(b)) s += `\nreplace_tex{\n  from:t="${b}*"\n  to:t="${t}"\n}\n`;
      else s += `\nset_tex{\n  from:t="${/_c$/i.test(b) ? b : b + '_c'}*"\n  to:t="${t}"\n  param:t="camo_skin_tex"\n}\n`;
    }
    $('blkText').value = s;
    $('blkNote').textContent = 'ひな形を入れました。from（ゲーム側の名前）はテンプレートの blk と照らし合わせて確認してください。';
  };
  $('btnBlkDownload').onclick = () => {
    const v = ($('blkVehicle').value || 'vehicle').trim();
    download((blkFile ? blkFile.name : v + '.blk'), $('blkText').value, 'text/plain');
  };
  $('btnBlkSave').onclick = async () => {
    if (!state.dir) return;
    try {
      const name = blkFile ? blkFile.name : (($('blkVehicle').value || '').trim() + '.blk');
      if (name === '.blk') { $('blkNote').textContent = '車両IDを入れてください（blk のファイル名になります）'; return; }
      await writeFile(blkFile ? blkFile.dirHandle : state.dir, name, $('blkText').value);
      await refreshFolder();
      blkFile = state.files.find(f => f.kind === 'blk' && f.name === name) || blkFile;
      $('blkNote').textContent = '保存しました: ' + name + '。ゲーム側で「カスタム迷彩リストを更新」すると反映されます。';
    } catch (err) { $('blkNote').textContent = '保存に失敗しました: ' + err.message; }
  };

  // ---------------- UV確認用グリッド ----------------
  // テクスチャ全体を n×n のマスに分け、マスごとに「番号-列行」（例 1-C7）を描く。
  // これをスキンとしてゲームで表示すれば、テクスチャのどこが機体のどこに貼られるかが分かる。
  state.gridN = 16; state.showGrid = false;
  const colName = i => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  function gridTextures() { return state.files.filter(f => (f.kind === 'tga' || f.kind === 'dds') && !/_n\.[^.]+$/i.test(f.name)); }
  function gridNumberOf(path) { const i = gridTextures().findIndex(f => f.path === path); return i < 0 ? 0 : i + 1; }
  function cellLabel(num, cx, cy) { return (num ? num + '-' : '') + colName(cx) + (cy + 1); }

  function drawGridImage(x, w, h, n, num, base) {
    const cw = w / n, ch = h / n;
    for (let cy = 0; cy < n; cy++) for (let cx = 0; cx < n; cx++) {
      const hue = (cx * 360 / n + (num - 1) * 47) % 360, light = 32 + (cy % 4) * 9 + ((cx + cy) % 2) * 6;
      x.fillStyle = `hsl(${hue},70%,${light}%)`;
      x.fillRect(cx * cw, cy * ch, Math.ceil(cw), Math.ceil(ch));
    }
    if (base) { x.globalAlpha = 0.35; x.drawImage(base, 0, 0, w, h); x.globalAlpha = 1; }
    // マスの線（4マスごとに太く）
    x.strokeStyle = 'rgba(255,255,255,.85)';
    for (let i = 0; i <= n; i++) {
      x.lineWidth = Math.max(1, w / 1024) * (i % 4 === 0 ? 3 : 1);
      x.beginPath(); x.moveTo(i * cw, 0); x.lineTo(i * cw, h); x.stroke();
      x.beginPath(); x.moveTo(0, i * ch); x.lineTo(w, i * ch); x.stroke();
    }
    // ラベルと上向き矢印（文字の向きで回転・反転も分かる）
    const fs = Math.max(8, Math.min(cw, ch) * 0.28);
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
    for (let cy = 0; cy < n; cy++) for (let cx = 0; cx < n; cx++) {
      const mx = (cx + 0.5) * cw, my = (cy + 0.5) * ch, t = cellLabel(num, cx, cy);
      x.font = `bold ${fs}px Arial, sans-serif`;
      x.lineWidth = fs * 0.18; x.strokeStyle = '#000'; x.strokeText(t, mx, my + fs * 0.15);
      x.fillStyle = '#fff'; x.fillText(t, mx, my + fs * 0.15);
      x.beginPath(); x.moveTo(mx, my - fs * 1.05); x.lineTo(mx - fs * 0.3, my - fs * 0.55); x.lineTo(mx + fs * 0.3, my - fs * 0.55); x.closePath();
      x.fillStyle = '#ffeb3b'; x.fill(); x.lineWidth = fs * 0.06; x.stroke();
    }
  }

  // 2D表示に重ねるガイド（線とラベルだけ）
  function drawGridGuide(x) {
    const d = state.doc, n = state.gridN, cw = d.width / n, ch = d.height / n, z = state.zoom;
    const num = d.fileRef ? gridNumberOf(d.fileRef.path) : 0;
    x.save();
    x.strokeStyle = 'rgba(255,235,59,.8)';
    for (let i = 0; i <= n; i++) {
      x.lineWidth = (i % 4 === 0 ? 2 : 1) / z;
      x.beginPath(); x.moveTo(i * cw, 0); x.lineTo(i * cw, d.height); x.stroke();
      x.beginPath(); x.moveTo(0, i * ch); x.lineTo(d.width, i * ch); x.stroke();
    }
    const fs = Math.max(10 / z, Math.min(cw, ch) * 0.16);
    x.font = `bold ${fs}px Arial, sans-serif`; x.textAlign = 'left'; x.textBaseline = 'top';
    x.lineWidth = fs * 0.2; x.strokeStyle = 'rgba(0,0,0,.8)'; x.fillStyle = '#ffeb3b';
    for (let cy = 0; cy < n; cy++) for (let cx = 0; cx < n; cx++) {
      const t = cellLabel(num, cx, cy), px = cx * cw + fs * 0.3, py = cy * ch + fs * 0.3;
      x.strokeText(t, px, py); x.fillText(t, px, py);
    }
    x.restore();
  }

  function openUvDialog() {
    $('uvGridN').value = state.gridN;
    $('chkShowGrid').checked = state.showGrid;
    const tex = gridTextures();
    $('uvList').innerHTML = '';
    if (!state.dir) $('uvList').innerHTML = '<li>先に「フォルダを開く」でスキンのフォルダを開いてください。</li>';
    tex.forEach((f, i) => { const li = document.createElement('li'); li.textContent = `${i + 1}: ${f.path}`; $('uvList').appendChild(li); });
    $('btnUvExport').disabled = !state.dir || !tex.length;
    $('btnScanExport').disabled = !state.dir || !tex.length;
    $('uvNote').textContent = '';
    $('dlgUv').showModal();
  }
  $('btnUv').onclick = openUvDialog;
  $('uvGridN').onchange = () => { state.gridN = +$('uvGridN').value; drawOverlay(); };
  $('chkShowGrid').onchange = e => { state.showGrid = e.target.checked; $('btnUv').classList.toggle('active', state.showGrid); drawOverlay(); };

  async function ensureDir(root, relPath) {
    let dir = root;
    for (const part of relPath.split('/').slice(0, -1)) if (part) dir = await dir.getDirectoryHandle(part, { create: true });
    return dir;
  }
  $('btnUvExport').onclick = async () => {
    if (!state.dir) return;
    let dest;
    try { dest = await window.showDirectoryPicker({ id: 'wt-uvcheck', mode: 'readwrite' }); }
    catch (err) { if (err.name !== 'AbortError') $('uvNote').textContent = '書き出し先を開けませんでした: ' + err.message; return; }
    if (await dest.isSameEntry(state.dir)) { $('uvNote').textContent = '元のスキンと同じフォルダには書き出せません。UserSkins の中に新しいフォルダ（例: uvcheck）を作って選んでください。'; return; }
    const n = state.gridN, withBase = $('chkUvBase').checked;
    const tex = gridTextures();
    const btn = $('btnUvExport'); btn.disabled = true;
    try {
      // blk と _n はそのままコピー（blk が参照するファイルがそろうように）
      for (const f of state.files.filter(f => f.kind === 'blk' || /_n\.[^.]+$/i.test(f.name))) {
        const dir = await ensureDir(dest, f.path);
        await writeFile(dir, f.name, await (await f.handle.getFile()).arrayBuffer());
      }
      for (let i = 0; i < tex.length; i++) {
        const f = tex[i];
        $('uvNote').textContent = `作成中 ${i + 1}/${tex.length}: ${f.path}`;
        await new Promise(r => setTimeout(r, 10));
        const src = C.decodeAny(f.name, await (await f.handle.getFile()).arrayBuffer());
        const c = makeCanvas(src.width, src.height), x = ctx2d(c);
        let base = null;
        if (withBase) {
          base = makeCanvas(src.width, src.height);
          const id = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
          for (let k = 3; k < id.data.length; k += 4) id.data[k] = 255;
          ctx2d(base).putImageData(id, 0, 0);
        }
        drawGridImage(x, src.width, src.height, n, i + 1, base);
        const img = x.getImageData(0, 0, src.width, src.height);
        for (let k = 3; k < img.data.length; k += 4) img.data[k] = src.data[k]; // アルファは元のまま（迷彩・被弾穴の意味を変えない）
        const out = { width: src.width, height: src.height, data: img.data };
        const data = f.kind === 'tga' ? C.encodeTGA(out) : C.encodeDDS(out, { format: 'DXT5', mipmaps: true });
        await writeFile(await ensureDir(dest, f.path), f.name, data);
      }
      $('uvNote').textContent = `「${dest.name}」に書き出しました（テクスチャ ${tex.length} 枚）。ゲームで「カスタム迷彩リストを更新」し、この迷彩を選んで見てください。見えた番号（例 1-C7）を、ここの「2Dにグリッドを表示」で探せます。`;
      state.showGrid = true; $('chkShowGrid').checked = true; $('btnUv').classList.add('active'); drawOverlay();
    } catch (err) { console.error(err); $('uvNote').textContent = '書き出しに失敗しました: ' + err.message; }
    btn.disabled = false;
  };

  // ---------------- スキャン用セット（試験） ----------------
  // ゲームを描画器として使い、画面のピクセル→テクスチャ座標の対応を求めるための縞模様スキン一式。
  // 00_white / 01_black を基準に、グレイコードの縦縞（u）と横縞（v）を粗い順に並べる。
  // 同じ視点で順にスクショを撮れば、各ピクセルの白黒からテクスチャ座標を復元できる（解析側は未実装）。
  const SCAN_BITS = 7;
  function scanPatterns() {
    const list = [{ id: '00_white', f: () => 1 }, { id: '01_black', f: () => 0 }];
    let k = 2;
    for (let b = 0; b < SCAN_BITS; b++) {
      for (const axis of ['u', 'v']) {
        const bit = SCAN_BITS - 1 - b;
        list.push({ id: String(k++).padStart(2, '0') + '_' + axis + b, axis, bit });
      }
    }
    return list;
  }
  function drawScanPattern(w, h, pat) {
    const img = new Uint8ClampedArray(w * h * 4), levels = 1 << SCAN_BITS;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let on;
      if (pat.f) on = pat.f();
      else {
        const t = pat.axis === 'u' ? Math.floor(x * levels / w) : Math.floor(y * levels / h);
        const g = t ^ (t >> 1);                          // グレイコード
        on = (g >> pat.bit) & 1;
      }
      const i = (y * w + x) * 4, v = on ? 255 : 0;
      img[i] = img[i + 1] = img[i + 2] = v; img[i + 3] = 255;
    }
    return img;
  }
  $('btnScanExport').onclick = async () => {
    if (!state.dir) return;
    let dest;
    try { dest = await window.showDirectoryPicker({ id: 'wt-uvscan', mode: 'readwrite' }); }
    catch (err) { if (err.name !== 'AbortError') $('uvNote').textContent = '書き出し先を開けませんでした: ' + err.message; return; }
    if (await dest.isSameEntry(state.dir)) { $('uvNote').textContent = '元のスキンと同じフォルダには書き出せません。'; return; }
    const count = +$('scanCount').value;
    const pats = scanPatterns().slice(0, count);
    const tex = gridTextures();
    const extra = state.files.filter(f => f.kind === 'blk' || /_n\.[^.]+$/i.test(f.name));
    $('btnScanExport').disabled = true;
    try {
      const sizes = [];
      for (const f of tex) { const im = C.decodeAny(f.name, await (await f.handle.getFile()).arrayBuffer()); sizes.push({ f, w: im.width, h: im.height, a: im.data }); }
      for (let p = 0; p < pats.length; p++) {
        const sub = await dest.getDirectoryHandle('uvscan_' + pats[p].id, { create: true });
        for (const f of extra) await writeFile(await ensureDir(sub, f.path), f.name, await (await f.handle.getFile()).arrayBuffer());
        for (const s of sizes) {
          $('uvNote').textContent = `作成中 ${p + 1}/${pats.length}: uvscan_${pats[p].id} / ${s.f.path}`;
          await new Promise(r => setTimeout(r, 5));
          const data = drawScanPattern(s.w, s.h, pats[p]);
          for (let k = 3; k < data.length; k += 4) data[k] = s.a[k];   // アルファは元のまま
          const out = { width: s.w, height: s.h, data };
          await writeFile(await ensureDir(sub, s.f.path), s.f.name, s.f.kind === 'tga' ? C.encodeTGA(out) : C.encodeDDS(out, { format: 'DXT5', mipmaps: true }));
        }
      }
      $('uvNote').textContent = `「${dest.name}」に ${pats.length} 種類の縞模様スキン（uvscan_00〜）を書き出しました。ゲームで同じ視点のまま、番号順に迷彩を切り替えてスクショを撮ってください。`;
    } catch (err) { console.error(err); $('uvNote').textContent = '書き出しに失敗しました: ' + err.message; }
    $('btnScanExport').disabled = false;
  };

  // ---------------- その他 ----------------
  function updateButtons() {
    const d = state.doc;
    $('btnUndo').disabled = !d || !d.undo.length;
    $('btnRedo').disabled = !d || !d.redo.length;
    $('btnExport').disabled = !d;
    $('btnSave').disabled = !d || !(d.fileRef || state.dir);
  }
  $('btnUndo').onclick = undo; $('btnRedo').onclick = redo;
  $('btnZoomFit').onclick = zoomFit;
  $('btnZoom100').onclick = () => { const r = viewport.getBoundingClientRect(); zoomAt(1 / state.zoom, r.width / 2, r.height / 2); };
  window.addEventListener('resize', () => applyView());

  const keyTools = { v: 'move', b: 'brush', e: 'eraser', i: 'picker', r: 'rect', o: 'ellipse', l: 'line', t: 'text', h: 'hand' };
  window.addEventListener('keydown', e => {
    if (e.target.closest('input, textarea, select') || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); if (!$('btnSave').disabled) openExport('save'); else if (state.doc) openExport('download'); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === ' ') { state.spaceDown = true; viewport.style.cursor = 'grab'; e.preventDefault(); return; }
    if (k === 'a') { setEditAlpha(!(state.doc && state.doc.editAlpha)); return; }
    if (k === '[') { $('optSize').value = Math.max(1, +$('optSize').value - 5); $('optSizeOut').textContent = $('optSize').value; return; }
    if (k === ']') { $('optSize').value = Math.min(400, +$('optSize').value + 5); $('optSizeOut').textContent = $('optSize').value; return; }
    if (keyTools[k]) setTool(keyTools[k]);
  });
  window.addEventListener('keyup', e => { if (e.key === ' ') { state.spaceDown = false; setTool(state.tool); } });
  window.addEventListener('beforeunload', e => { if (state.doc && state.doc.dirty) { e.preventDefault(); e.returnValue = ''; } });

  setTool('brush');
  updateButtons();

  // ---------------- 初回のご案内 ----------------
  (function welcome() {
    let hide = false;
    try { hide = localStorage.getItem('wtSkinEditor.hideWelcome') === '1'; } catch (e) { /* 保存できない環境では毎回出す */ }
    const dlg = $('dlgWelcome');
    const done = () => { try { if ($('wlHide').checked) localStorage.setItem('wtSkinEditor.hideWelcome', '1'); } catch (e) { /* 無視 */ } };
    dlg.addEventListener('close', done);
    $('wlOpenFolder').onclick = () => { dlg.close(); $('btnOpenFolder').click(); };
    $('wlOpenFile').onclick = () => { dlg.close(); $('btnOpenFile').click(); };
    $('wlOpenModel').onclick = () => {
      dlg.close();
      const b3 = $('btn3d');
      if (b3.disabled) { setStatus('3D表示を使えません（vendor フォルダを確認してください）', true); return; }
      if ($('view3d').hidden) b3.click();
      $('btnModel').click();
    };
    if (!hide) dlg.showModal();
  })();
  // テスト・デバッグ用
  // 3D表示から使う口
  function compositeTo(canvas) {
    const d = state.doc; if (!d) return;
    const x = ctx2d(canvas);
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    x.fillStyle = '#000'; x.fillRect(0, 0, canvas.width, canvas.height);
    x.imageSmoothingQuality = 'medium';
    const drawStroke = () => { x.globalCompositeOperation = 'source-over'; x.globalAlpha = +strokeCanvas.style.opacity; x.drawImage(strokeCanvas, 0, 0, canvas.width, canvas.height); };
    for (const l of d.layers) {
      if (l.visible) { x.globalAlpha = l.opacity; x.globalCompositeOperation = l.blend; x.drawImage(l.canvas, 0, 0, canvas.width, canvas.height); }
      if (strokeCanvas && strokeCanvas._after === l.id) drawStroke();
    }
    x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
  }
  const api3d = {
    hasDoc: () => !!state.doc,
    docFile: () => state.doc && state.doc.fileRef ? state.doc.fileRef.path : null,
    folderTextures: () => state.files.filter(f => f.kind === 'tga' || f.kind === 'dds').map(f => f.path),
    folderRev: () => state.folderRev || 0,
    async blkTexts() {
      const out = [];
      for (const f of state.files.filter(x => x.kind === 'blk')) out.push({ path: f.path, text: await (await f.handle.getFile()).text() });
      return out;
    },
    async readFolderTexture(path) {
      const f = state.files.find(x => x.path === path); if (!f) return null;
      return C.decodeAny(f.name, await (await f.handle.getFile()).arrayBuffer());
    },
    async openFolderTexture(path) {
      const f = state.files.find(x => x.path === path); if (!f || !confirmDiscard()) return false;
      await openTextureBuffer(f.name, await (await f.handle.getFile()).arrayBuffer(), f); return true;
    },
    docSize: () => state.doc ? { w: state.doc.width, h: state.doc.height } : null,
    docName: () => state.doc ? state.doc.name : '',
    tool: () => state.tool,
    brushSize: () => +$('optSize').value,
    compositeTo,
    // 3D上のブラシ。座標はテクスチャのピクセル
    brushBegin(p, erase) { if (!state.doc || op) return false; startBrush(p, erase); return true; },
    brushStamp(p) { if (op && op.kind === 'brush') { stampAt(p); op.last = p; } },
    brushLineTo(p) { if (op && op.kind === 'brush') moveBrush(p); },
    brushEnd() { if (op && op.kind === 'brush') { const o = op; op = null; endBrush(o); } },
    pick(p) { if (state.doc) pickColor(p); },
    // 2D表示をこの位置に合わせる
    centerOn(p) {
      const r = viewport.getBoundingClientRect();
      state.panX = r.width / 2 - p.x * state.zoom; state.panY = r.height / 2 - p.y * state.zoom; applyView();
      drawOverlay(x => { const z = state.zoom; x.save(); x.strokeStyle = '#d9a441'; x.lineWidth = 2 / z; x.beginPath(); x.arc(p.x, p.y, 20 / z, 0, Math.PI * 2); x.moveTo(p.x - 30 / z, p.y); x.lineTo(p.x + 30 / z, p.y); x.moveTo(p.x, p.y - 30 / z); x.lineTo(p.x, p.y + 30 / z); x.stroke(); x.restore(); });
    },
    setStatus,
    relayout() { applyView(); },
    fit() { zoomFit(); },
  };
  window.WTSkinEditor = { drawGridImage, state, flatten, openTextureBuffer, addImageLayer, setTool, setEditAlpha, undo, redo, encodeCurrent, api3d };
})();
