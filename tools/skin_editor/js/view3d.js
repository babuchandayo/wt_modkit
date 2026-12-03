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
    updateTexture(false);
    controls.update();
    renderer.render(scene, camera);
  }

  // ---------------- モデル読み込み ----------------
  function applyMaterials() {
    for (const m of materials) {
      const useEdited = m.use && E.hasDoc();
      m.mat.map = useEdited ? tex : m.orig;
      m.mat.needsUpdate = true;
      if (useEdited) editedMats.add(m.mat); else editedMats.delete(m.mat);
    }
  }

  function renderMaterialList() {
    const ul = $('mat3dList'); ul.innerHTML = '';
    for (const m of materials) {
      const li = document.createElement('li');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = m.use;
      cb.onchange = () => { m.use = cb.checked; applyMaterials(); };
      const lab = document.createElement('label');
      lab.append(cb, document.createTextNode(' ' + m.name + (m.texName ? '（' + m.texName + '）' : '')));
      li.appendChild(lab); ul.appendChild(li);
    }
    $('mat3dBox').hidden = materials.length === 0;
  }

  function guessUse(name, texName) {
    if (!E.hasDoc()) return true;
    const base = E.docName().replace(/\.[^.]+$/, '').toLowerCase().replace(/_(c|a|n)$/, '');
    const hay = (name + ' ' + (texName || '')).toLowerCase();
    return hay.includes(base);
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
        const texName = orig && orig.name ? orig.name : (orig && orig.image && orig.image.src ? orig.image.src.split('/').pop() : '');
        const entry = { mat, name: (src && src.name) || ('マテリアル' + (seen.size + 1)), orig, texName, use: false };
        seen.set(src, entry);
        return mat;
      });
      o.material = Array.isArray(o.material) ? out : out[0];
    });
    materials = [...seen.values()];
    // どれも名前で当たらなければ全部に貼る
    materials.forEach(m => { m.use = guessUse(m.name, m.texName); });
    if (!materials.some(m => m.use)) materials.forEach(m => { m.use = true; });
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

  async function loadModelFiles(files) {
    if (!renderer) init();
    const list = [...files];
    const main = list.find(f => /\.(glb|gltf|obj|fbx)$/i.test(f.name));
    if (!main) { E.setStatus('OBJ / glTF / GLB / FBX のファイルを選んでください', true); return; }
    // 同時に選んだファイル（.bin や テクスチャ、.mtl）を名前で引けるようにする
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
      }
      let tris = 0; root.traverse(o => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
      let hasUV = false; root.traverse(o => { if (o.isMesh && o.geometry.attributes.uv) hasUV = true; });
      setupModel(root, kind);
      $('model3dName').textContent = main.name;
      E.setStatus(`モデルを読み込みました: ${main.name}（${Math.round(tris).toLocaleString()} 三角形）` + (hasUV ? '' : ' ※UVがないため塗れません'), !hasUV);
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
      return { hit: h, paintable: editedMats.has(mat) };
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
      if (!res.paintable) { E.setStatus('この部分には編集中のテクスチャが貼られていません（右のマテリアル一覧で選べます）', true); stop(e); return; }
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
    el.addEventListener('dblclick', e => { const res = hitAt(e); if (res) E.centerOn(uvToPx(res.hit.uv)); });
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
  $('chkFlipV').onchange = e => { flipV = !e.target.checked; updateTexture(true); };
  $('tex3dRes').onchange = () => updateTexture(true);
  $('btnFit3d').onclick = fitCamera;
  host.addEventListener('dragover', e => { e.preventDefault(); host.classList.add('drop'); });
  host.addEventListener('dragleave', () => host.classList.remove('drop'));
  host.addEventListener('drop', e => { e.preventDefault(); host.classList.remove('drop'); if (e.dataTransfer.files.length) loadModelFiles(e.dataTransfer.files); });

  // テスト用
  window.WTSkinEditor.view3d = { loadModelFiles, get scene() { return scene; }, get camera() { return camera; }, get renderer() { return renderer; }, get controls() { return controls; }, updateTexture };
})();
