/* ============================================================================
 * pdf-reader.js — 讀「固定資產盤點表」PDF 的文字層
 * ----------------------------------------------------------------------------
 * 提供：readPdfText(bytes) / rowsFromPdf(result)
 * 依賴：core.js
 *
 * 財產系統直接匯出的 PDF 帶有文字層，這裡把文字連同座標讀出來，
 * 再依照欄位的 x 位置還原成表格。全程在瀏覽器本機完成，不需要 OCR。
 * 掃描件（純圖片、沒有文字層）讀不到東西，會由 app.js 提示使用者重新匯出。
 * ==========================================================================*/

function latin1(u8){                       // 位元組 → 字元一對一，方便用正規表示式掃描
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return s;
}
function a85decode(u8){
  const out = []; let tuple = 0, n = 0;
  for (let i = 0; i < u8.length; i++){
    const c = u8[i];
    if (c === 0x7E) break;                                     // ~> 結束
    if (c <= 32) continue;                                     // 空白
    if (c === 0x7A && n === 0){ out.push(0,0,0,0); continue; }  // z = 四個 0
    tuple = tuple * 85 + (c - 33); n++;
    if (n === 5){
      out.push(Math.floor(tuple/16777216)&255, Math.floor(tuple/65536)&255,
               Math.floor(tuple/256)&255, tuple&255);
      tuple = 0; n = 0;
    }
  }
  if (n > 0){
    for (let i = n; i < 5; i++) tuple = tuple * 85 + 84;
    const b = [Math.floor(tuple/16777216)&255, Math.floor(tuple/65536)&255,
               Math.floor(tuple/256)&255, tuple&255];
    for (let i = 0; i < n - 1; i++) out.push(b[i]);
  }
  return new Uint8Array(out);
}
async function inflate(u8){
  // PDF 的 Flate 串流後面常有補齊用的多餘位元組，瀏覽器的解壓縮器會為此報錯，
  // 所以這裡自己收 chunk，錯誤發生時保留已經解出來的內容。
  const rd = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const chunks = []; let total = 0;
  try{
    for(;;){
      const { done, value } = await rd.read();
      if (done) break;
      chunks.push(value); total += value.length;
    }
  }catch{ /* 尾端雜訊，忽略 */ }
  const out = new Uint8Array(total); let p = 0;
  for (const c of chunks){ out.set(c, p); p += c.length; }
  return out;
}

async function pdfObjects(bytes){
  const s = latin1(bytes), objs = new Map();
  const re = /(\d+)\s+0\s+obj([\s\S]*?)endobj/g;
  let m;
  while ((m = re.exec(s))){
    const body = m[2], bodyStart = m.index + m[0].length - body.length - 6;
    objs.set(+m[1], { body, bodyStart });
  }
  return { s, objs };
}
async function pdfStream(bytes, o){
  if (!o) return null;
  const i = o.body.indexOf('stream');
  if (i < 0) return null;
  const head = o.body.slice(0, i);
  let start = o.bodyStart + i + 6;
  if (bytes[start] === 13) start++;
  if (bytes[start] === 10) start++;
  const j = o.body.lastIndexOf('endstream');
  let raw = bytes.subarray(start, j >= 0 ? o.bodyStart + j : bytes.length);
  try{
    if (/ASCII85Decode/.test(head)) raw = a85decode(raw);
    if (/FlateDecode/.test(head))   raw = await inflate(raw);
  }catch{ return null; }
  return raw;
}

function parseCMap(txt){
  const map = new Map();
  for (const blk of txt.match(/beginbfchar[\s\S]*?endbfchar/g) || [])
    for (const mm of blk.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g))
      map.set(parseInt(mm[1],16), utf16be(mm[2]));
  for (const blk of txt.match(/beginbfrange[\s\S]*?endbfrange/g) || [])
    for (const mm of blk.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)){
      const a = parseInt(mm[1],16), b = parseInt(mm[2],16), base = parseInt(mm[3],16);
      for (let k = a; k <= Math.min(b, a + 65535); k++) map.set(k, String.fromCharCode(base + k - a));
    }
  return map;
}
function utf16be(hex){
  if (hex.length % 2) hex = '0' + hex;
  let out = '';
  for (let i = 0; i + 4 <= hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i,i+4),16));
  if (hex.length === 2) out = String.fromCharCode(parseInt(hex,16));
  return out;
}

const N_ = '[-+]?[\\d.]+';
const TOK = new RegExp(
    '<([0-9A-Fa-f\\s]*)>\\s*Tj'
  + '|\\[([\\s\\S]*?)\\]\\s*TJ'
  + `|(${N_})\\s+(${N_})\\s+(TD|Td)`
  + `|${N_}\\s+${N_}\\s+${N_}\\s+${N_}\\s+(${N_})\\s+(${N_})\\s+Tm`
  + `|/\\w+\\s+(${N_})\\s+Tf`
  + '|(BT|ET|T\\*)', 'g');

function decodeHex(h, cmap){
  const s = h.replace(/\s/g,'');
  let out = '';
  for (let i = 0; i + 4 <= s.length; i += 4) out += cmap.get(parseInt(s.slice(i,i+4),16)) ?? '';
  return out;
}

function pageItems(content, cmap, pageH, pageNo){
  const items = [];
  let x = 0, y = 0, lx = 0, ly = 0, size = 12, cur = null;
  const flush = () => { if (cur && cur.text.trim()) items.push(cur); cur = null; };
  const push = t => {
    if (!t) return;
    if (cur) cur.text += t;
    else cur = { page: pageNo, x, y: pageH - y, size, text: t };
  };
  let m; TOK.lastIndex = 0;
  while ((m = TOK.exec(content))){
    if (m[1] !== undefined) push(decodeHex(m[1], cmap));
    else if (m[2] !== undefined)
      push([...m[2].matchAll(/<([0-9A-Fa-f\s]*)>/g)].map(p => decodeHex(p[1], cmap)).join(''));
    else if (m[5]){ flush(); lx += +m[3]; ly += +m[4]; x = lx; y = ly; }
    else if (m[6] !== undefined){ flush(); lx = +m[6]; ly = +m[7]; x = lx; y = ly; }
    else if (m[8] !== undefined) size = +m[8];
    else if (m[9]){ flush(); if (m[9] !== 'T*'){ lx = ly = x = y = 0; } }
  }
  flush();
  return items;
}

async function readPdfText(bytes){
  const { objs } = await pdfObjects(bytes);
  const cmap = new Map();
  for (const o of objs.values()){
    const r = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(o.body);
    if (!r) continue;
    const st = await pdfStream(bytes, objs.get(+r[1]));
    if (st) for (const [k,v] of parseCMap(latin1(st))) cmap.set(k,v);
  }
  let kids = [];
  for (const o of objs.values()){
    if (!/\/Type\s*\/Pages/.test(o.body)) continue;
    const k = /\/Kids\s*\[([\s\S]*?)\]/.exec(o.body);
    if (k){ kids = [...k[1].matchAll(/(\d+)\s+0\s+R/g)].map(x => +x[1]); break; }
  }
  if (!kids.length) kids = [...objs.keys()].filter(n => /\/Contents/.test(objs.get(n).body));

  const items = [], pages = [];
  for (let i = 0; i < kids.length; i++){
    const o = objs.get(kids[i]); if (!o) continue;
    const mb = new RegExp(`/MediaBox\\s*\\[\\s*${N_}\\s+${N_}\\s+(${N_})\\s+(${N_})`).exec(o.body);
    const w = mb ? +mb[1] : 612, h = mb ? +mb[2] : 792;
    pages.push([w, h]);
    let content = '';
    for (const c of o.body.matchAll(/\/Contents\s+(\d+)\s+0\s+R/g)){
      const st = await pdfStream(bytes, objs.get(+c[1]));
      if (st) content += latin1(st) + '\n';
    }
    if (content) items.push(...pageItems(content, cmap, h, i));
  }
  return { items, pages };
}

/* ── 依欄位 x 位置還原成資料列 ── */
const PDF_COLS = {
  '項次': [0.000, 0.030], '編號': [0.030, 0.100], '單位': [0.100, 0.145],
  '名稱': [0.145, 0.230], '規格': [0.230, 0.400], '序號': [0.400, 0.600],
  '日期': [0.600, 0.700], '位置': [0.700, 0.850],
};
const BODY_TOP = 0.17, BODY_BOTTOM = 0.90;      // 只取表格主體，濾掉頁首頁尾
// 資產編號：英數為主，但實際資料出現過 * 這類符號（例如 35295700*S），
// 所以連字號、斜線等常見標籤符號一併放行。開頭仍要求英數，才不會誤吃到欄位標題。
const ASSET_NO = /^[0-9A-Z][0-9A-Z*\-\/.#_]{5,19}$/;

function colOf(x, w){
  const f = x / w;
  for (const [name, [a,b]] of Object.entries(PDF_COLS)) if (f >= a && f < b) return name;
  return null;
}

// 頁首的保管人欄位：形如「D000000166謝炳順」（員編 + 姓名）
const KEEPER_X = [0.40, 0.60];
const KEEPER_RE = /^([A-Za-z]\d{6,12})(.+)$/;

/** 從頁首找出這一頁的保管人。找不到回傳 null。 */
function keeperOfPage(pageItems, w, h){
  for (const i of pageItems){
    if (i.y / h >= BODY_TOP) continue;                       // 只看頁首
    const f = i.x / w;
    if (f < KEEPER_X[0] || f >= KEEPER_X[1]) continue;
    const m = KEEPER_RE.exec(i.text.trim());
    if (m) return { id: m[1], name: m[2].trim() };
  }
  return null;
}

/**
 * 把讀到的文字還原成資料列。
 * 每一列會帶上 _page（第幾頁，從 1 起算）與 _keeper / _keeperId，
 * 讓使用者可以只挑某幾位保管人或某個頁數範圍匯入。
 */
function rowsFromPdf({ items, pages }){
  // 先依頁分桶，避免 203 頁時每頁都掃一次完整的 items
  const byPage = pages.map(() => []);
  for (const i of items) if (byPage[i.page]) byPage[i.page].push(i);

  const rows = [];
  pages.forEach(([w,h], pg) => {
    const all = byPage[pg];
    const keeper = keeperOfPage(all, w, h);
    const page = all.filter(i => i.y/h >= BODY_TOP && i.y/h <= BODY_BOTTOM)
                    .sort((a,b) => a.y - b.y || a.x - b.x);
    const anchors = page.filter(i => colOf(i.x,w) === '編號' && ASSET_NO.test(i.text.trim()))
                        .map(i => ({ y:i.y, no:i.text.trim(), cells:{} }));
    if (!anchors.length) return;
    for (const i of page){
      const c = colOf(i.x, w);
      if (!c || c === '項次' || c === '編號') continue;
      let owner = null;
      for (const a of anchors){ if (i.y >= a.y - i.size*0.6) owner = a; else break; }
      if (owner) (owner.cells[c] ||= []).push([i.y, i.text.trim()]);
    }
    for (const a of anchors){
      const join = k => (a.cells[k] || []).sort((p,q) => p[0]-q[0]).map(p => p[1]).join('');
      rows.push({ '設備名稱': join('名稱'), '數量': '1', '設備編號': a.no,
                  '放置位置': join('位置'),
                  '保管人': keeper ? keeper.name : '',
                  _page: pg + 1,
                  _keeperId: keeper ? keeper.id : '',
                  _keeper: keeper ? keeper.name : '' });
    }
  });
  return rows;
}

/**
 * 把資料列依保管人彙整，供匯入對話框列出。
 * 同一位保管人若在 PDF 裡分成好幾段（不同單號），會合併成一筆。
 */
function groupKeepers(rows){
  const m = new Map();
  for (const r of rows){
    const k = r._keeperId || r._keeper || '(未標示)';
    if (!m.has(k)) m.set(k, { id: r._keeperId, name: r._keeper, key: k, count: 0, pages: [] });
    const g = m.get(k);
    g.count++;
    if (g.pages[g.pages.length - 1] !== r._page) g.pages.push(r._page);
  }
  // 頁碼壓成「1-62, 200」這種易讀的形式
  for (const g of m.values()) g.pageLabel = compactPages(g.pages);
  return [...m.values()].sort((a,b) => a.pages[0] - b.pages[0]);
}

/** [1,2,3,7,9,10] → "1-3, 7, 9-10" */
function compactPages(pages){
  const out = [];
  for (let i = 0; i < pages.length; i++){
    const start = pages[i];
    while (i + 1 < pages.length && pages[i+1] === pages[i] + 1) i++;
    out.push(start === pages[i] ? `${start}` : `${start}-${pages[i]}`);
  }
  return out.join(', ');
}

/**
 * 解析使用者輸入的頁數範圍，例如 "1-62, 70, 80-85"。
 * 回傳頁碼的 Set；格式錯誤或超出範圍則丟出錯誤。
 */
function parsePageRange(text, maxPage){
  const set = new Set();
  const parts = String(text).split(/[,，\s]+/).filter(Boolean);
  if (!parts.length) throw new Error('請輸入頁數，例如 1-62 或 3,5,10-12');
  for (const part of parts){
    const m = /^(\d+)(?:\s*[-–~到]\s*(\d+))?$/.exec(part);
    if (!m) throw new Error(`看不懂「${part}」，格式請用 1-62 或 3,5,10-12`);
    const a = +m[1], b = m[2] ? +m[2] : a;
    if (a < 1 || b > maxPage) throw new Error(`頁數要在 1 到 ${maxPage} 之間（「${part}」超出範圍）`);
    if (a > b) throw new Error(`「${part}」的起迄顛倒了`);
    for (let p = a; p <= b; p++) set.add(p);
  }
  return set;
}
