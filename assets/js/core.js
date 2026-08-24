/* ============================================================================
 * core.js — 共用常數、資料狀態與小工具
 * ----------------------------------------------------------------------------
 * 提供：FIELDS / MAX_PHOTOS / state / $ / esc / key / rocToday / blankAsset / parseDelimited / mapHeader
 * 依賴：無（最先載入）
 * ==========================================================================*/

'use strict';

const FIELDS = ['設備名稱','數量','設備編號','保管人','分機','放置位置','盤點日期'];
const MAX_PHOTOS = 2;              // 一項資產最多幾張佐證照片（表格是兩格）
const SLOTS = [...Array(MAX_PHOTOS).keys()];
// 匯入 CSV 時的欄名別名：不同來源的標題用字不一，這裡統一對應回 FIELDS。
const ALIAS = {
  '設備名稱':['設備名稱','財產名稱','品名','資產名稱','名稱','item','name'],
  '數量'    :['數量','數量(個)','qty','quantity','件數'],
  '設備編號':['設備編號','財產編號','資產編號','編號','財產標籤','assetno','asset_no','no'],
  '保管人'  :['保管人','保管人員','使用人','管理人','keeper'],
  '分機'    :['分機','分機號碼','聯絡分機','ext','extension'],
  '放置位置':['放置位置','存放位置','位置','地點','存放地點','location','place'],
  '盤點日期':['盤點日期','日期','date','盤點日'],
};
/** 欄名比對前先正規化：去掉空白與標點、轉小寫。 */
const norm = s => String(s||'').replace(/[\s　_\-()（）:：]/g,'').toLowerCase();
/** 把一個 CSV 標題對應到 FIELDS 裡的欄位名稱；對不到回傳 null。
 *  先找完全相同的，再退而求其次找包含關係。 */
function mapHeader(h){
  const n = norm(h);
  for (const f of FIELDS) if (ALIAS[f].some(a => norm(a) === n)) return f;
  for (const f of FIELDS) if (n && ALIAS[f].some(a => n.includes(norm(a)))) return f;
  return null;
}

/* ══════════════ 狀態 ══════════════ */
/**
 * 全域資料狀態。
 *   assets — 資產陣列，每一項是 { ...FIELDS, _id, photos: [photo] }
 *   pool   — 還沒配對到任何資產的照片
 * photo 物件：{ name, blob, w, h, url, mtime, pinned?, detached? }
 *   pinned   使用者手動指派的，自動配對不會把它搬走
 *   detached 使用者手動移除的，自動配對不會再把它配回去
 */
const state = { assets: [], pool: [] };
let seq = 0;
/** querySelector 的簡寫。 */
const $ = s => document.querySelector(s);
/** escape 成安全的 HTML／XML 文字（產生 docx 的 XML 也用同一個）。 */
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/** 建立一筆資產，缺的欄位補空字串，數量預設 1、盤點日期預設今天。 */
function blankAsset(o={}){
  const a = { _id: ++seq, photos: [] };
  FIELDS.forEach(f => a[f] = o[f] ?? '');
  if (!a['數量']) a['數量'] = '1';
  if (!a['盤點日期']) a['盤點日期'] = rocToday();
  return a;
}
/** 回傳民國格式日期，例如 115/08/21。 */
function rocToday(d = new Date()){
  const p = n => String(n).padStart(2,'0');
  return `${d.getFullYear()-1911}/${p(d.getMonth()+1)}/${p(d.getDate())}`;
}

/* ══════════════ 分頁切換 ══════════════ */
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', x===b));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === 'pane-'+b.dataset.tab));
});

/* ══════════════ 匯入 ══════════════ */
/** 解析 CSV／TSV，支援雙引號跳脫；回傳二維陣列並濾掉全空的列。 */
function parseDelimited(text, delim){
  const rows = []; let row = [], cur = '', q = false;
  text = text.replace(/\r\n?/g,'\n');
  for (let i=0;i<text.length;i++){
    const c = text[i];
    if (q){
      if (c === '"'){ if (text[i+1] === '"'){ cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim){ row.push(cur); cur = ''; }
    else if (c === '\n'){ row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length){ row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}

/** 正規化字串以便比對：轉大寫、去掉所有非英數字元。
 *  用於資產編號的比對（照片檔名、下拉選單、去重都靠它）。 */
const key = s => String(s||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
