/* ============================================================================
 * app.js — 流程串接與事件綁定（最後載入）
 * ----------------------------------------------------------------------------
 * 提供：handleSheetFile / generate / download，以及所有 DOM 事件綁定與啟動
 * 依賴：以上全部
 * ==========================================================================*/

/* --- 清單匯入 ------------------------------------------------------------ */

/**
 * 跳出「要匯入哪些」對話框，讓使用者挑整份／某幾位保管人／某個頁數範圍，
 * 順便問這批要帶入的分機（盤點表沒有這一欄）。
 * 回傳 { rows, ext }；按取消則回傳 null。
 *
 * 盤點表通常是整個部門一起印，這個對話框就是用來只抓自己要盤的那一段。
 */
function askImportScope(rows, pageCount){
  return new Promise(resolve => {
    const dlg = $('#impDlg');
    const groups = groupKeepers(rows);

    $('#impSummary').textContent =
      `這份盤點表共 ${pageCount} 頁、${rows.length} 項資產，分屬 ${groups.length} 位保管人。`;
    $('#impAllCount').textContent = `${rows.length} 項`;

    $('#impKeeperList').innerHTML = groups.map((g, i) =>
      `<label><input type="checkbox" data-gi="${i}">`
      + `<span class="nm">${esc(g.name || '(未標示)')}</span>`
      + `<span class="id">${esc(g.id || '')}</span>`
      + `<span class="ct">${g.count} 項 · 第 ${esc(g.pageLabel)} 頁</span></label>`).join('');
    $('#impPageInput').value = '';
    $('#impPageMsg').textContent = '';
    // 分機刻意不清空：同一個人連續匯入好幾批時不用重打
    dlg.querySelector('input[name=impMode][value=all]').checked = true;

    const mode = () => dlg.querySelector('input[name=impMode]:checked').value;

    /** 依目前的選擇算出要匯入哪些列；格式有問題時回傳 { error }。 */
    const pick = () => {
      if (mode() === 'all') return { rows };
      if (mode() === 'keeper'){
        const sel = new Set([...$('#impKeeperList').querySelectorAll('input:checked')]
                      .map(c => groups[+c.dataset.gi].key));
        return { rows: rows.filter(r => sel.has(r._keeperId || r._keeper || '(未標示)')) };
      }
      try{
        const pset = parsePageRange($('#impPageInput').value, pageCount);
        return { rows: rows.filter(r => pset.has(r._page)) };
      }catch(e){ return { error: e.message }; }
    };

    const refresh = () => {
      $('#impKeeperBox').classList.toggle('on', mode() === 'keeper');
      $('#impPageBox').classList.toggle('on', mode() === 'pages');
      const r = pick();
      $('#impPageMsg').textContent = mode() === 'pages' ? (r.error || '') : '';
      $('#impPageMsg').style.color = r.error ? 'var(--danger)' : 'var(--muted)';
      const n = r.rows ? r.rows.length : 0;
      $('#impPicked').textContent = r.error ? '—' : `已選 ${n} 項`;
      $('#impOk').disabled = !!r.error || n === 0;
      $('#impOk').textContent = n ? `匯入 ${n} 項` : '匯入';
    };

    dlg.oninput = refresh;
    dlg.onchange = refresh;
    $('#impSelAll').onclick = () => {
      $('#impKeeperList').querySelectorAll('input').forEach(c => c.checked = true);
      refresh();
    };
    $('#impSelNone').onclick = () => {
      $('#impKeeperList').querySelectorAll('input').forEach(c => c.checked = false);
      refresh();
    };

    const done = value => { dlg.oninput = dlg.onchange = null; dlg.close(); resolve(value); };
    $('#impOk').onclick     = () => {
      const r = pick();
      if (!r.error && r.rows.length) done({ rows: r.rows, ext: $('#impExtInput').value.trim() });
    };
    $('#impCancel').onclick = () => done(null);
    dlg.onclose             = () => resolve(null);      // Esc 關閉也算取消

    refresh();
    dlg.showModal();
  });
}

/**
 * 匯入資產清單。支援兩種檔案：
 *   .pdf  財產系統匯出的「固定資產盤點表」，讀文字層（pdf-reader.js）
 *   .csv  本工具「下載目前清單 CSV」存下來的檔案
 * PDF 會先問要匯入哪些範圍。保管人由每一頁的表頭自動帶入，
 * PDF 沒有的欄位（分機等）匯入後用「補上 PDF 沒有的欄位」那排一次填。
 * 設備編號重複的項目會略過。
 */
async function handleSheetFile(f){
  const bar = $('#impBar'), msg = $('#impMsg');
  msg.innerHTML = '';
  try{
    let rows, ext = '';          // ext：匯入對話框問到的分機，盤點表本身沒有這一欄
    if (/\.pdf$/i.test(f.name)){
      bar.style.display = 'block'; bar.firstElementChild.style.width = '35%';
      const res = await readPdfText(new Uint8Array(await f.arrayBuffer()));
      bar.firstElementChild.style.width = '80%';
      if (res.items.length < 10){
        msg.innerHTML = '<div class="warnbox">⚠ 這份 PDF 讀不到文字（應該是掃描件）。'
          + '請回財產系統重新匯出一份 PDF，或改用「手動新增」。</div>';
        return;
      }
      rows = rowsFromPdf(res);
      bar.style.display = 'none';
      // 整個部門一起印時，先問要匯入哪一段、分機填什麼
      const picked = await askImportScope(rows, res.pages.length);
      if (!picked){
        msg.innerHTML = '<div class="warnbox">已取消匯入。</div>';
        return;
      }
      ({ rows, ext } = picked);
    } else {
      let t = await f.text();
      if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
      const raw = parseDelimited(t, t.includes('\t') ? '\t' : ',');
      const head = raw[0].map(mapHeader);
      rows = raw.slice(1).map(r => {
        const o = {}; head.forEach((k,i) => { if (k) o[k] = String(r[i] ?? '').trim(); });
        return o;
      });
    }
    if (!rows.length){
      msg.innerHTML = '<div class="warnbox">⚠ 沒有讀到任何資料列。</div>';
      return;
    }
    const have = new Set(state.assets.map(a => key(a['設備編號'])));
    let added = 0, dup = 0;
    for (const r of rows){
      const k = key(r['設備編號']);
      if (k && have.has(k)){ dup++; continue; }
      if (k) have.add(k);
      // 保管人由 PDF 每頁的表頭帶入，分機由匯入對話框帶入；兩者都以檔案裡原有的值優先
      state.assets.push(blankAsset({ ...r, '分機': r['分機'] || ext }));
      added++;
    }
    rematchAll(); render();
    msg.innerHTML = `<div class="warnbox" style="background:#e3f5e8;border-color:#b7e0c3;color:#137333">`
      + `✓ 匯入 <b>${added}</b> 項${dup ? `（略過 ${dup} 項重複的資產編號）` : ''}`
      + `${ext ? `，分機都填 ${esc(ext)}` : ''}。接著到步驟 2 加照片。</div>`;
  }catch(e){
    msg.innerHTML = `<div class="warnbox">⚠ 讀取失敗：${esc(e.message)}</div>`;
  }finally{
    setTimeout(() => { bar.style.display='none'; bar.firstElementChild.style.width='0'; }, 600);
  }
}

/* --- 產出 ---------------------------------------------------------------- */

/** 把 Blob 存成檔案（觸發瀏覽器下載）。 */
function download(blob, name){
  const u = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = u; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 4000);   // 給下載一點時間再回收
}

const GEN_BTNS   = '#btnPdf,#btnPdfReady,#btnSplit,#btnDocx';
const SPLIT_SIZE = 50;        // 「分批產出」每個檔案幾項

/**
 * 產生檔案並下載，過程中鎖住產出按鈕並顯示進度條。
 * @param list   要產出的資產陣列
 * @param kind   'pdf' 或 'docx'
 * @param suffix 檔名後綴（分批產出時用）
 */
async function generate(list, kind = 'pdf', suffix = ''){
  if (!list.length) return alert('沒有可產出的項目。');
  const bar = $('#genBar'), fill = bar.firstElementChild;
  bar.style.display = 'block';
  document.querySelectorAll(GEN_BTNS).forEach(b => b.disabled = true);
  try{
    PDF_DPI = +$('#pdfDpi').value || 200;
    const build = kind === 'pdf' ? buildPdf : buildDocx;
    const blob = await build(list, p => fill.style.width = (p*100)+'%');
    fill.style.width = '100%';
    download(blob, `資產自主盤點資料表_${rocToday().replace(/\//g,'')}${suffix}.${kind === 'pdf' ? 'pdf' : 'docx'}`);
  }catch(e){ alert('產生失敗：' + e.message); }
  finally{
    document.querySelectorAll(GEN_BTNS).forEach(b => b.disabled = false);
    setTimeout(() => { bar.style.display='none'; fill.style.width='0'; }, 800);
  }
}

/** 把目前的清單存成 CSV，之後可以直接拖回本工具（明年盤點只要換照片）。 */
function exportCsv(){
  const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const csv = '﻿'                                   // BOM，Excel 才不會亂碼
    + [FIELDS.concat('照片張數').map(q).join(',')]
      .concat(state.assets.map(a => FIELDS.map(f => q(a[f])).concat(q(a.photos.length)).join(',')))
      .join('\r\n');
  download(new Blob([csv], { type: 'text/csv' }), '資產盤點清單.csv');
}

/* --- 事件綁定與啟動 ------------------------------------------------------- */
/**
 * 全部的 DOM 事件都集中在這裡綁定。
 * 其他 .js 只定義函式、不直接碰 DOM，這樣載入順序就不會出問題。
 */
function init(){
  // 步驟 1：分頁切換
  document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
    document.querySelectorAll('.tabs button')
      .forEach(x => x.setAttribute('aria-selected', x === b));
    document.querySelectorAll('.pane')
      .forEach(p => p.classList.toggle('on', p.id === 'pane-' + b.dataset.tab));
  });

  // 步驟 1：上傳盤點表 PDF / CSV
  wireDrop($('#dropSheet'), $('#fileSheet'), fs => { if (fs[0]) handleSheetFile(fs[0]); });

  // 步驟 1：手動新增一筆
  $('#btnAddOne').onclick = () => {
    const o = {
      '設備名稱': $('#m_name').value, '設備編號': $('#m_no').value,
      '數量':     $('#m_qty').value,  '放置位置': $('#m_loc').value,
    };
    if (!o['設備名稱'] && !o['設備編號']) return alert('至少要填設備名稱或設備編號。');
    state.assets.push(blankAsset(o));
    ['#m_name', '#m_no'].forEach(s => $(s).value = '');   // 名稱與編號清空，其餘留著方便連續輸入
    rematchAll();
    render();
  };

  // 批次填欄位：把填了的欄位蓋到清單裡每一項
  $('#btnToday').onclick = () => $('#bulkDate').value = rocToday();
  $('#btnBulk').onclick = () => {
    const m = {
      '保管人':   $('#bulkKeeper').value, '分機':     $('#bulkExt').value,
      '放置位置': $('#bulkLoc').value,    '盤點日期': $('#bulkDate').value,
    };
    const fields = Object.entries(m).filter(([, v]) => v.trim());
    if (!fields.length) return alert('請先填上要套用的欄位。');
    if (!state.assets.length) return alert('清單還是空的，請先在步驟 1 匯入資料。');
    for (const a of state.assets)
      for (const [f, v] of fields) a[f] = v.trim();
    render();
    alert(`已把 ${fields.map(([f]) => f).join('、')} 套用到 ${state.assets.length} 項。`);
  };

  // 步驟 2：照片
  wireDrop($('#dropPhoto'), $('#filePhoto'), addPhotos);
  $('#filePick').onchange = async () => {
    const files = [...$('#filePick').files];
    $('#filePick').value = '';                 // 清掉才能重複選同一個檔案
    await addPhotosToAsset(files);
  };

  // 步驟 3：表格與產出
  bindTable();
  $('#btnPdf').onclick      = () => generate(state.assets, 'pdf');
  $('#btnPdfReady').onclick = () => generate(state.assets.filter(a => a.photos.length >= MAX_PHOTOS), 'pdf');
  $('#btnDocx').onclick     = () => generate(state.assets, 'docx');
  $('#btnSplit').onclick    = async () => {
    for (let i = 0; i < state.assets.length; i += SPLIT_SIZE){
      await generate(state.assets.slice(i, i + SPLIT_SIZE), 'pdf',
                     `_第${Math.floor(i / SPLIT_SIZE) + 1}批`);
      await new Promise(r => setTimeout(r, 900));   // 讓瀏覽器有時間處理上一個下載
    }
  };
  $('#btnCsv').onclick   = exportCsv;
  $('#btnClear').onclick = () => {
    if (!confirm('確定清空所有資料？')) return;
    state.assets = [];
    state.pool.forEach(dropPhoto);
    state.pool = [];
    render();
  };

  render();
}

document.addEventListener('DOMContentLoaded', init);
