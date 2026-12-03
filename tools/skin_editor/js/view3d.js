// 3D表示とモデル上でのペイント。three.js r147（vendor/）を使う。
// モデルは利用者が用意した OBJ / glTF(GLB) / FBX を読み込む。ゲームのファイルは読まない。
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const E = window.WTSkinEditor && window.WTSkinEditor.api3d;
  if (!E) return;
  if (!window.THREE) {
    $('btn3d').disabled = true; $('btn3d').title = 'three.js を読み込めませんでした（vendor フォルダを確認してください）';
    return;
  }
  const T = window.THREE;
  if (window.MeshBVHLib) {
    T.BufferGeometry.prototype.computeBoundsTree = MeshBVHLib.computeBoundsTree;
    T.BufferGeometry.prototype.disposeBoundsTree = MeshBVHLib.disposeBoundsTree;
    T.Mesh.prototype.raycast = MeshBVHLib.acceleratedRaycast;
  }

  const panel = $('view3d'), host = $('view3dCanvas');
  let renderer = null, scene, camera, controls, modelRoot = null, raycaster, cursor;
  let tex = null, texCanvas = null, lastRev = -1, lastUpload = 0;
  let flipV = true;          // true: UV の v が上向き（OBJ/FBX）。glTF は false
  let materials = [];        // { mat, name, use, orig }
  const editedMats = new Set();

  function init() {
    renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputEncoding = T.sRGBEncoding;
    host.appendChild(renderer.domElement);
    scene = new T.Scene();
    scene.background = new T.Color(0x2a2d31);
    camera = new T.PerspectiveCamera(40, 1, 0.01, 10000);
    camera.position.set(3, 2, 4);
    scene.add(new T.HemisphereLight(0xffffff, 0x404040, 0.9));
    const dl = new T.DirectionalLight(0xffffff, 0.8); dl.position.set(3, 5, 4); scene.add(dl);
    const dl2 = new T.DirectionalLight(0xffffff, 0.3); dl2.position.set(-4, -2, -3); scene.add(dl2);
    controls = new T.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    raycaster = new T.Raycaster();
    raycaster.firstHitOnly = true;
    cursor = new T.Mesh(new T.RingGeometry(0.85, 1, 32), new T.MeshBasicMaterial({ color: 0xd9a441, side: T.DoubleSide, depthTest: false, transparent: true }));
    cursor.renderOrder = 999; cursor.visible = false; scene.add(cursor);
    texCanvas = document.createElement('canvas');
    tex = new T.CanvasTexture(texCanvas);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    new ResizeObserver(resize).observe(host);
    bindPointer();
    resize();
    loop();
  }

  function resize() {
    if (!renderer) return;
    const w = host.clientWidth || 1, h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + 'px'; renderer.domElement.style.height = h + 'px';
    camera.aspect = w / h; camera.updateProjectionMatrix();
    E.relayout();
  }

  // 編集中テクスチャを 3D 用キャンバスへ写す
  function updateTexture(force) {
    if (!E.hasDoc()) return;
    const rev = window.WTSkinEditor.state.rev, now = performance.now();
    if (!force && rev === lastRev) return;
    if (!force && now - lastUpload < 60) return; // 描画中は約16fpsまで
    const s = E.docSize(), max = +$('tex3dRes').value;
    const k = Math.min(1, max / Math.max(s.w, s.h));
    const w = Math.max(1, Math.round(s.w * k)), h = Math.max(1, Math.round(s.h * k));
    if (texCanvas.width !== w || texCanvas.height !== h) {
      texCanvas.width = w; texCanvas.height = h;
      tex.dispose();
    }
    E.compositeTo(texCanvas);
    tex.flipY = flipV;
    tex.needsUpdate = true;
    lastRev = rev; lastUpload = now;
  }

  function loop() {
    requestAnimationFrame(loop);
    if (panel.hidden) return;
    syncWithEditor();
    updateTexture(false);
    controls.update();
    renderer.render(scene, camera);
  }

  // ---------------- モデル読み込み・マテリアル ----------------
  // materials: { mat, name, orig(Texture|null), texName, assign: 'edit' | 'orig' | 'none' | 'file:<path>' }
  const fileTexCache = new Map();   // path -> Texture（表示専用）
  let lastDocKey = null, lastFolderRev = -1;
  let blkMap = new Map();          // ゲーム側テクスチャ名（norm済み） -> フォルダ内のファイルパス（blk の from/to から）

  async function loadBlkMap() {
    blkMap = new Map();
    const files = E.folderTextures();
    for (const { path, text } of await E.blkTexts()) {
      const dir = path.includes('/') ? path.replace(/[^/]*$/, '') : '';
      const re = /(?:set_tex|replace_tex)\s*\{([^}]*)\}/g; let m;
      while ((m = re.exec(text))) {
        const from = /from\s*:\s*t\s*=\s*"([^"]*)"/.exec(m[1]), to = /to\s*:\s*t\s*=\s*"([^"]*)"/.exec(m[1]);
        if (!from || !to) continue;
        const target = (dir + to[1].replace(/\\/g, '/')).toLowerCase();
        const hit = files.find(p => p.toLowerCase() === target);
        if (hit) blkMap.set(norm(from[1].replace(/\*$/, '')), hit);
      }
    }
  }

  const norm = s => (s || '').toLowerCase().replace(/\.[^.\/\\]+$/, '').split(/[\\/]/).pop().replace(/_(c|a|d|diff|diffuse|albedo)$/, '');

  function rgbaToTexture(img) {
    // 表示用。アルファは無視して不透明にする（_c のアルファは迷彩・被弾穴用で色ではないため）
    const max = 2048, k = Math.min(1, max / Math.max(img.width, img.height));
    const src = document.createElement('canvas'); src.width = img.width; src.height = img.height;
    const id = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
    for (let i = 3; i < id.data.length; i += 4) id.data[i] = 255;
    src.getContext('2d').putImageData(id, 0, 0);
    let c = src;
    if (k < 1) { c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); }
    const t = new T.CanvasTexture(c); t.encoding = T.sRGBEncoding; t.flipY = flipV; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return t;
  }

  async function fileTexture(path) {
    if (fileTexCache.has(path)) return fileTexCache.get(path);
    const img = await E.readFolderTexture(path);
    const t = img ? rgbaToTexture(img) : null;
    fileTexCache.set(path, t);
    return t;
  }

  async function applyMaterials() {
    editedMats.clear();
    for (const m of materials) {
      let map = null;
      if (m.assign === 'edit' && E.hasDoc()) { map = tex; editedMats.add(m.mat); }
      else if (m.assign === 'orig') map = m.orig;
      else if (m.assign.startsWith('file:')) { try { map = await fileTexture(m.assign.slice(5)); } catch (e) { console.error(e); } }
      if (map && map !== tex) map.flipY = map.isCanvasTexture || map.isDataTexture ? flipV : map.flipY;
      if (map) map.needsUpdate = true;
      m.mat.map = map;
      m.mat.color.set(map ? 0xffffff : 0x9a9a9a);
      m.mat.needsUpdate = true;
    }
  }

  function renderMaterialList() {
    const ul = $('mat3dList'); ul.innerHTML = '';
    const files = E.folderTextures().filter(p => !/_n\.[^.]+$/i.test(p));
    for (const m of materials) {
      const li = document.createElement('li');
      const name = document.createElement('div'); name.className = 'matname';
      name.textContent = m.name + (m.texName ? '（' + m.texName + '）' : '');
      const sel = document.createElement('select');
      const opts = [['edit', '編集中のテクスチャ（塗れる）'], ...(m.orig ? [['orig', 'モデル付属のテクスチャ']] : []),
        ...files.map(p => ['file:' + p, 'フォルダ: ' + p]), ['none', 'なし（グレー）']];
      for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); }
      if (![...sel.options].some(o => o.value === m.assign)) m.assign = 'none';
      sel.value = m.assign;
      sel.onchange = () => { m.assign = sel.value; applyMaterials(); };
      li.append(name, sel); ul.appendChild(li);
    }
    $('mat3dBox').hidden = materials.length === 0;
  }

  // マテリアル名・付属テクスチャ名から、編集中のテクスチャ／フォルダ内のテクスチャを推測して割り当てる
  function autoAssign(onlyUnset) {
    const docKey = E.hasDoc() ? norm(E.docFile() || E.docName()) : null;
    const files = E.folderTextures().filter(p => !/_n\.[^.]+$/i.test(p));
    for (const m of materials) {
      if (onlyUnset && m.assign !== 'none' && m.assign !== 'orig') continue;
      const keys = [norm(m.name), norm(m.texName)].filter(Boolean);
      if (docKey && keys.includes(docKey)) { m.assign = 'edit'; continue; }
      const viaBlk = keys.map(k => blkMap.get(k)).find(Boolean);
      if (viaBlk && docKey && norm(viaBlk) === docKey) { m.assign = 'edit'; continue; }
      const hit = viaBlk || files.find(p => keys.includes(norm(p)));
      if (hit) { m.assign = 'file:' + hit; continue; }
      if (!onlyUnset) m.assign = m.orig ? 'orig' : 'none';
    }
    if (!onlyUnset && materials.length === 1 && materials[0].assign !== 'edit' && !materials[0].orig) materials[0].assign = 'edit';
  }

  // 編集中のテクスチャが変わったら、そのファイルを表示していたマテリアルを「編集中」に切り替える
  function syncWithEditor() {
    const docFile = E.hasDoc() ? (E.docFile() || E.docName()) : null;
    const fr = E.folderRev();
    if (docFile === lastDocKey && fr === lastFolderRev) return;
    const prevDoc = lastDocKey, prevFolderRev = lastFolderRev;
    lastDocKey = docFile; lastFolderRev = fr;
    if (!materials.length) return;
    fileTexCache.forEach(t => t && t.dispose()); fileTexCache.clear();
    if (fr !== prevFolderRev) loadBlkMap().then(() => { autoAssign(true); renderMaterialList(); applyMaterials(); });
    for (const m of materials) {
      if (m.assign === 'edit' && prevDoc && prevDoc !== docFile) m.assign = E.folderTextures().includes(prevDoc) ? 'file:' + prevDoc : (m.orig ? 'orig' : 'none');
      if (docFile && m.assign === 'file:' + docFile) m.assign = 'edit';
    }
    autoAssign(true);
    renderMaterialList();
    applyMaterials();
  }

  function setupModel(root, kind) {
    if (modelRoot) { scene.remove(modelRoot); modelRoot.traverse(o => { if (o.geometry) { o.geometry.disposeBoundsTree && o.geometry.disposeBoundsTree(); o.geometry.dispose(); } }); }
    modelRoot = root;
    flipV = kind !== 'gltf';
    $('chkFlipV').checked = !flipV;
    const seen = new Map();
    root.traverse(o => {
      if (!o.isMesh) return;
      if (o.geometry.computeBoundsTree) o.geometry.computeBoundsTree();
      const list = Array.isArray(o.material) ? o.material : [o.material];
      const out = list.map(src => {
        if (seen.has(src)) return seen.get(src).mat;
        // 光源の当たり方をそろえるため StandardMaterial に置き換える
        const mat = new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0.0, side: T.DoubleSide });
        const orig = src && src.map ? src.map : null;
        const texName = (src && src.userData && src.userData.texName) || (orig && orig.name ? orig.name : (orig && orig.image && orig.image.src && !orig.image.src.startsWith('blob:') ? orig.image.src.split('/').pop() : ''));
        const entry = { mat, name: (src && src.name) || ('マテリアル' + (seen.size + 1)), orig, texName, assign: 'none', tris: 0 };
        seen.set(src, entry);
        return mat;
      });
      o.material = Array.isArray(o.material) ? out : out[0];
      // マテリアルごとのおおよその三角形数（いちばん大きい部分を自動で開くため）
      const g = o.geometry, total = (g.index ? g.index.count : g.attributes.position.count) / 3;
      const entries = list.map(src => seen.get(src));
      if (g.groups && g.groups.length && entries.length > 1) g.groups.forEach(gr => { const e = entries[gr.materialIndex || 0]; if (e) e.tris += gr.count / 3; });
      else if (entries[0]) entries[0].tris += total;
    });
    materials = [...seen.values()];
    autoAssign(false);
    lastDocKey = E.hasDoc() ? (E.docFile() || E.docName()) : null; lastFolderRev = E.folderRev();
    scene.add(root);
    fitCamera();
    renderMaterialList();
    applyMaterials();
    updateTexture(true);
  }

  function fitCamera() {
    if (!modelRoot) return;
    const box = new T.Box3().setFromObject(modelRoot), size = box.getSize(new T.Vector3()), c = box.getCenter(new T.Vector3());
    const r = Math.max(size.x, size.y, size.z) || 1;
    controls.target.copy(c);
    camera.near = r / 1000; camera.far = r * 100; camera.updateProjectionMatrix();
    camera.position.copy(c).add(new T.Vector3(r * 0.9, r * 0.6, r * 1.1));
    controls.update();
  }

  // 選んだ画像ファイル（DDS / TGA / PNG / JPG）を Texture にする
  async function imageFileToTexture(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'dds' || ext === 'tga') return rgbaToTexture(window.WTCodecs.decodeAny(file.name, await file.arrayBuffer()));
    const bmp = await createImageBitmap(file);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
    const t = new T.CanvasTexture(c); t.encoding = T.sRGBEncoding; t.flipY = flipV; return t;
  }

  // MTL を最小限だけ読む: newmtl と map_Kd（色テクスチャ）
  function parseMtl(text) {
    const out = new Map(); let cur = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim(); if (!line || line[0] === '#') continue;
      const sp = line.indexOf(' '), key = (sp < 0 ? line : line.slice(0, sp)).toLowerCase(), val = sp < 0 ? '' : line.slice(sp + 1).trim();
      if (key === 'newmtl') { cur = val; out.set(cur, null); }
      else if (key === 'map_kd' && cur) out.set(cur, val.split(/\s+-\S+\s+\S+\s*/).pop().trim().split(/[\\/]/).pop());
    }
    return out;
  }

  async function loadModelFiles(files) {
    if (!renderer) init();
    const list = [...files];
    const main = list.find(f => /\.(glb|gltf|obj|fbx)$/i.test(f.name));
    if (!main) { E.setStatus('OBJ / glTF / GLB / FBX のファイルを選んでください', true); return; }
    // 同時に選んだファイル（.bin や テクスチャ、.mtl）を名前で引けるようにする
    const byName = new Map(list.map(f => [f.name.toLowerCase(), f]));
    const urls = new Map(list.map(f => [f.name.toLowerCase(), URL.createObjectURL(f)]));
    const manager = new T.LoadingManager();
    manager.setURLModifier(u => { const n = decodeURIComponent(u.split(/[\\/]/).pop()).toLowerCase(); return urls.get(n) || u; });
    const ext = main.name.split('.').pop().toLowerCase();
    E.setStatus('モデルを読み込み中: ' + main.name);
    try {
      let root, kind;
      if (ext === 'glb' || ext === 'gltf') {
        const g = await new T.GLTFLoader(manager).loadAsync(urls.get(main.name.toLowerCase()));
        root = g.scene; kind = 'gltf';
      } else if (ext === 'fbx') {
        root = new T.FBXLoader(manager).parse(await main.arrayBuffer(), ''); kind = 'fbx';
      } else {
        root = new T.OBJLoader(manager).parse(await main.text()); kind = 'obj';
        flipV = true;
        // .mtl があれば、マテリアルごとの色テクスチャ（DDS / TGA も可）を付ける
        const mtlFile = list.find(f => /\.mtl$/i.test(f.name));
        if (mtlFile) {
          const maps = parseMtl(await mtlFile.text());
          const texCache = new Map();
          const mats = new Set(); root.traverse(o => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => mats.add(m)); });
          for (const m of mats) {
            const tn = maps.get(m.name); if (!tn) continue;
            m.userData.texName = tn;
            const f = byName.get(tn.toLowerCase()); if (!f) continue;
            if (!texCache.has(tn)) { try { texCache.set(tn, await imageFileToTexture(f)); } catch (e) { console.warn(e); texCache.set(tn, null); } }
            m.map = texCache.get(tn);
          }
        }
      }
      let tris = 0; root.traverse(o => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
      let hasUV = false; root.traverse(o => { if (o.isMesh && o.geometry.attributes.uv) hasUV = true; });
      await loadBlkMap();
      setupModel(root, kind);
      $('model3dName').textContent = main.name;
      // 編集中のテクスチャがどこにも貼られていなければ、いちばん大きい部分のテクスチャを開いてすぐ塗れるようにする
      if (!materials.some(m => m.assign === 'edit')) {
        const cand = materials.filter(m => m.assign.startsWith('file:')).sort((a, b) => b.tris - a.tris)[0];
        if (cand && await E.openFolderTexture(cand.assign.slice(5))) syncWithEditor();
      }
      const nEdit = materials.filter(m => m.assign === 'edit').length;
      E.setStatus(`モデルを読み込みました: ${main.name}（${Math.round(tris).toLocaleString()} 三角形、マテリアル ${materials.length}、編集中テクスチャを貼った部分 ${nEdit}）` + (hasUV ? '' : ' ※UVがないため塗れません'), !hasUV);
    } catch (err) {
      console.error(err);
      E.setStatus('モデルを読み込めませんでした: ' + err.message, true);
    }
  }

  // ---------------- ペイント ----------------
  const ndc = new T.Vector2();
  function hitAt(e) {
    if (!modelRoot) return null;
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObject(modelRoot, true);
    for (const h of hits) {
      if (!h.uv) continue;
      const mats = Array.isArray(h.object.material) ? h.object.material : [h.object.material];
      const mat = h.face && mats[h.face.materialIndex || 0] || mats[0];
      return { hit: h, paintable: editedMats.has(mat), entry: materials.find(m => m.mat === mat) };
    }
    return null;
  }
  function uvToPx(uv) {
    const s = E.docSize();
    let u = uv.x - Math.floor(uv.x), v = uv.y - Math.floor(uv.y);
    return { x: u * s.w, y: (flipV ? 1 - v : v) * s.h };
  }
  // ヒットした三角形の「テクスチャ1ピクセルあたりのワールド長」
  function texelWorldSize(h) {
    const g = h.object.geometry, pos = g.attributes.position, uv = g.attributes.uv, f = h.face;
    if (!uv) return 0;
    const s = E.docSize();
    const a = new T.Vector3().fromBufferAttribute(pos, f.a).applyMatrix4(h.object.matrixWorld);
    const b = new T.Vector3().fromBufferAttribute(pos, f.b).applyMatrix4(h.object.matrixWorld);
    const c = new T.Vector3().fromBufferAttribute(pos, f.c).applyMatrix4(h.object.matrixWorld);
    const ua = new T.Vector2(uv.getX(f.a) * s.w, uv.getY(f.a) * s.h), ub = new T.Vector2(uv.getX(f.b) * s.w, uv.getY(f.b) * s.h), uc = new T.Vector2(uv.getX(f.c) * s.w, uv.getY(f.c) * s.h);
    const wArea = new T.Vector3().subVectors(b, a).cross(new T.Vector3().subVectors(c, a)).length() / 2;
    const tArea = Math.abs((ub.x - ua.x) * (uc.y - ua.y) - (uc.x - ua.x) * (ub.y - ua.y)) / 2;
    return tArea > 1e-9 ? Math.sqrt(wArea / tArea) : 0;
  }
  function showCursor(res) {
    if (!res || !['brush', 'eraser'].includes(E.tool())) { cursor.visible = false; return; }
    const h = res.hit, n = h.face.normal.clone().transformDirection(h.object.matrixWorld);
    const r = (E.brushSize() / 2) * texelWorldSize(h);
    cursor.visible = r > 0;
    cursor.position.copy(h.point).addScaledVector(n, r * 0.02);
    cursor.lookAt(h.point.clone().add(n));
    cursor.scale.setScalar(Math.max(r, 1e-6));
    cursor.material.color.set(res.paintable ? 0xd9a441 : 0x888888);
  }

  let painting = null;
  function bindPointer() {
    // OrbitControls より先に受け取るため、親要素のキャプチャ段階で拾う
    const el = host;
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.altKey) return;           // Alt / 右 / 中ボタンは視点操作
      const tool = E.tool();
      const res = hitAt(e);
      if (!res) return;                                  // 何もない所は視点操作
      if (tool === 'picker') { E.pick(uvToPx(res.hit.uv)); stop(e); return; }
      if (tool === 'move' || tool === 'hand') { E.centerOn(uvToPx(res.hit.uv)); return; }
      if (tool !== 'brush' && tool !== 'eraser') { E.centerOn(uvToPx(res.hit.uv)); E.setStatus('3D上で使えるのはブラシ・消しゴム・スポイトです。クリックした位置を2D表示に合わせました'); return; }
      if (!res.paintable) { E.setStatus(res.entry && res.entry.assign.startsWith('file:') ? 'この部分は「' + res.entry.assign.slice(5) + '」です。ダブルクリックで開くと塗れます' : 'この部分には編集中のテクスチャが貼られていません（右の一覧で割り当てられます）', true); stop(e); return; }
      const p = uvToPx(res.hit.uv);
      if (!E.brushBegin(p, tool === 'eraser')) return;
      painting = { lastPx: p, lastX: e.clientX, lastY: e.clientY, size: E.brushSize() };
      el.setPointerCapture(e.pointerId);
      stop(e);
    }, true);
    el.addEventListener('pointermove', e => {
      if (!painting) { if (!e.buttons) showCursor(hitAt(e)); return; }
      stop(e);
      // 画面上で細かく区切ってレイを飛ばし、UVの切れ目をまたがないように塗る
      const dx = e.clientX - painting.lastX, dy = e.clientY - painting.lastY, dist = Math.hypot(dx, dy);
      const n = Math.min(24, Math.max(1, Math.ceil(dist / 3)));
      let last = null;
      for (let i = 1; i <= n; i++) {
        const fake = { clientX: painting.lastX + dx * i / n, clientY: painting.lastY + dy * i / n };
        const res = hitAt(fake);
        if (!res || !res.paintable) { painting.lastPx = null; continue; }
        const p = uvToPx(res.hit.uv);
        const lp = painting.lastPx;
        if (lp && Math.hypot(p.x - lp.x, p.y - lp.y) < painting.size * 1.5) E.brushLineTo(p);
        else E.brushStamp(p);
        painting.lastPx = p; last = res;
      }
      painting.lastX = e.clientX; painting.lastY = e.clientY;
      if (last) showCursor(last);
    }, true);
    const end = e => { if (!painting) return; painting = null; E.brushEnd(); stop(e); };
    el.addEventListener('pointerup', end, true);
    el.addEventListener('pointercancel', end, true);
    el.addEventListener('pointerleave', () => { if (!painting) cursor.visible = false; });
    el.addEventListener('dblclick', async e => {
      const res = hitAt(e); if (!res) return;
      const p = uvToPx(res.hit.uv);
      if (res.entry && res.entry.assign.startsWith('file:')) {
        // フォルダのテクスチャが貼られた部分なら、それを開いて編集できるようにする
        if (await E.openFolderTexture(res.entry.assign.slice(5))) { syncWithEditor(); E.centerOn(p); }
        return;
      }
      E.centerOn(p);
    });
  }
  function stop(e) { e.stopPropagation(); e.preventDefault(); }

  // ---------------- UI ----------------
  $('btn3d').onclick = () => {
    panel.hidden = !panel.hidden;
    $('btn3d').classList.toggle('active', !panel.hidden);
    if (!panel.hidden && !renderer) init();
    resize();
    E.fit();
    if (!panel.hidden) updateTexture(true);
  };
  $('btnModel').onclick = () => $('modelInput').click();
  $('modelInput').onchange = e => { const fs = e.target.files; if (fs.length) loadModelFiles(fs); e.target.value = ''; };
  $('chkFlipV').onchange = e => { flipV = !e.target.checked; updateTexture(true); applyMaterials(); };
  $('tex3dRes').onchange = () => updateTexture(true);
  $('btnFit3d').onclick = fitCamera;
  host.addEventListener('dragover', e => { e.preventDefault(); host.classList.add('drop'); });
  host.addEventListener('dragleave', () => host.classList.remove('drop'));
  host.addEventListener('drop', e => { e.preventDefault(); host.classList.remove('drop'); if (e.dataTransfer.files.length) loadModelFiles(e.dataTransfer.files); });

  // テスト用
  window.WTSkinEditor.view3d = { loadModelFiles, get scene() { return scene; }, get camera() { return camera; }, get renderer() { return renderer; }, get controls() { return controls; }, updateTexture };
})();
