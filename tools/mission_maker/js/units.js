// units.csv（ゲームの言語ファイル）から車両の内部名と表示名の一覧を作る。
// units.csv は各自のPCで testLocalization を有効にすると lang フォルダに書き出される。ブラウザ内だけで読む。
(function (root) {
  'use strict';

  // ; 区切り、" で囲む CSV（"" は " ひとつ）
  function parseCsv(text, sep = ';') {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  // ゼロ幅スペース、国旗などのアイコン用の文字（U+2400〜25FF、私用領域）、文字としての \t \n を除く
  const clean = (s) => (s || '').replace(/\\[tn]/g, ' ').replace(/[\u200b\u2400-\u25ff\ue000-\uf8ff]/g, '')
    .replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

  // 返り値: [{ id, name, full }]。id が mission の unit_class に入る名前
  function parseUnitsCsv(text, lang = 'Japanese') {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const rows = parseCsv(text);
    if (!rows.length) throw new Error('CSV が空です');
    const head = rows[0].map((h) => h.replace(/[<>]/g, ''));
    if (!/^ID/.test(head[0])) throw new Error('units.csv の形式ではありません（1列目が ID ではない）');
    let col = head.indexOf(lang);
    const en = head.indexOf('English');
    if (col < 0) col = en;
    const shop = new Map(), full = new Map();
    for (let r = 1; r < rows.length; r++) {
      const key = rows[r][0];
      if (!key || key.includes('/')) continue; // tracked_vehicles/〜 などはAI用の別枠なので除く
      const m = key.match(/^(.+)_(shop|0)$/);
      if (!m) continue;
      const name = clean(rows[r][col]) || clean(rows[r][en]);
      (m[2] === 'shop' ? shop : full).set(m[1], name);
    }
    const list = [];
    for (const [id, name] of shop) list.push({ id, name, full: full.get(id) || '' });
    list.sort((a, b) => a.id.localeCompare(b.id));
    return list;
  }

  const api = { parseCsv, parseUnitsCsv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.UnitsCsv = api;
})(typeof window !== 'undefined' ? window : globalThis);
