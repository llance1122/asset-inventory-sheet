/* ============================================================================
 * render.js — 畫面渲染：資產表格、未配對照片區、單頁預覽
 * ----------------------------------------------------------------------------
 * 提供：render() / renderPool() / preview(asset) / bindTable()
 * 依賴：core.js、photos.js、export-pdf.js（預覽用真實版面）
 * ==========================================================================*/

const PREVIEW_SCALE = 1.6;   // 預覽 canvas 的倍率（1 = 72dpi）

/** 綁定資產表格的事件。表格只有 innerHTML 會被換掉，元素本身不會，
 *  所以事件用委派的方式綁在 <table> 上，啟動時綁一次就好。 */
function bindTable(){
  const t = $('#tbl');

  // 任一欄位輸入 → 直接寫回資料
  t.oninput = e => {
    const inp = e.target.closest('input[data-f]');
    if (!inp) return;
    state.assets[+inp.closest('tr').dataset.i][inp.dataset.f] = inp.value;
  };

  // 設備編號改動 → 重新配對照片（配對是拿編號去比對照片檔名）
  t.onchange = e => { if (e.target.dataset.f === '設備編號') { rematchAll(); render(); } };

  t.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    const i = +b.closest('tr').dataset.i;
    switch (b.dataset.act){
      case 'del':                                   // 刪除整列，照片退回未配對區
        for (const p of state.assets[i].photos){ p.pinned = false; state.pool.push(p); }
        state.assets.splice(i, 1);
        render();
        break;
      case 'prev':                                  // 預覽這一頁實際的版面
        preview(state.assets[i]);
        break;
      case 'rmph': {                                // 移除單張照片
        const p = state.assets[i].photos.splice(+b.dataset.k, 1)[0];
        // detached：退回未配對區後不會被自動配對再抓回來，避免使用者的決定被覆蓋
        if (p){ p.pinned = false; p.detached = true; state.pool.push(p); }
        render();
        break;
      }
      case 'addph':                                 // 空格的「＋」：直接補照片
        requestPhotosFor(i);
        break;
    }
  };
}

/** 重畫資產表格、統計數字與提醒訊息。資料一有變動就呼叫它。 */
function render(){
  const t = $('#tbl');
  t.innerHTML = '<thead><tr><th>#</th>' + FIELDS.map(f => `<th>${f}</th>`).join('')
    + '<th>照片</th><th>狀態</th><th></th></tr></thead><tbody>'
    + state.assets.map((a,i) => {
        const n = a.photos.length;
        const st = n >= MAX_PHOTOS ? '<span class="badge ok">齊全</span>'
                 : n === 1 ? '<span class="badge warn">只有1張</span>'
                 : '<span class="badge no">缺照片</span>';
        const th = SLOTS.map(k => a.photos[k]
          ? `<span class="th"><img src="${a.photos[k].url}" title="${esc(a.photos[k].name)}">`
            + `<button class="x" data-act="rmph" data-k="${k}" title="移除這張照片">×</button></span>`
          : `<button class="slot" data-act="addph" title="加入照片">＋</button>`).join('');
        return `<tr class="${n?'':'bad'}" data-i="${i}"><td>${i+1}</td>`
          + FIELDS.map(f => `<td><input data-f="${f}" value="${esc(a[f])}"></td>`).join('')
          + `<td><div class="thumbs">${th}</div></td><td>${st}</td>`
          + `<td style="white-space:nowrap"><button data-act="prev">預覽</button>`
          + `<button data-act="del" class="danger">刪</button></td></tr>`;
      }).join('') + '</tbody>';

  const ready = state.assets.filter(a => a.photos.length >= MAX_PHOTOS).length;
  const some  = state.assets.filter(a => a.photos.length === 1).length;
  const none  = state.assets.filter(a => !a.photos.length).length;
  $('#stats').innerHTML =
    `<span>資產 <b>${state.assets.length}</b> 項</span>`
  + `<span>照片齊全 <b style="color:var(--ok)">${ready}</b></span>`
  + `<span>只有1張 <b style="color:var(--warn)">${some}</b></span>`
  + `<span>缺照片 <b style="color:var(--danger)">${none}</b></span>`
  + `<span>未配對照片 <b>${state.pool.length}</b> 張</span>`;

  // 批次填欄位的按鈕直接講清楚會影響幾項，按下去之前就看得到範圍
  const bulk = $('#btnBulk');
  if (bulk){
    bulk.textContent = state.assets.length ? `套用到全部 ${state.assets.length} 項` : '套用到全部';
    bulk.disabled = !state.assets.length;
  }

  const w = $('#warnbox');
  const dup = new Map();
  state.assets.forEach(a => { const k = key(a['設備編號']); if (k) dup.set(k,(dup.get(k)||0)+1); });
  const dups = [...dup].filter(([,c]) => c > 1).map(([k]) => k);
  const noNo = state.assets.filter(a => !key(a['設備編號'])).length;
  const msgs = [];
  if (dups.length) msgs.push(`設備編號重複：${dups.slice(0,8).join('、')}${dups.length>8?' …':''}（照片會同時配到重複項）`);
  if (noNo) msgs.push(`有 ${noNo} 項沒有設備編號，無法自動配對照片。`);
  w.style.display = msgs.length ? 'block' : 'none';
  w.innerHTML = msgs.map(m => '⚠ ' + esc(m)).join('<br>');

  renderPool();
}

function renderPool(){
  const wrap = $('#poolWrap');
  if (!state.pool.length){ wrap.innerHTML = ''; return; }
  wrap.innerHTML = `<p class="hint"><b>未配對照片 ${state.pool.length} 張</b>
    — 勾選後指派給某一項資產（一項最多 ${MAX_PHOTOS} 張），或直接刪掉不要的。</p>
    <div class="row" style="margin:8px 0">
      <select id="poolTarget" style="width:340px">${
        state.assets.map((a,i) => `<option value="${i}">${esc(a['設備編號']||'(無編號)')} — ${esc(a['設備名稱'])}`
          + ` (${a.photos.length}/${MAX_PHOTOS})</option>`).join('')
      }</select>
      <button id="poolAssign">把勾選的照片指派過去</button>
      <button id="poolDel" class="danger">刪除勾選的</button>
      <button id="poolClear" class="danger">全部清除</button>
    </div>
    <div class="pool">${state.pool.map((p,i) =>
      `<figure><label><input type="checkbox" data-pi="${i}" style="width:auto">
        <img src="${p.url}"></label><figcaption title="${esc(p.name)}">${esc(p.name)}</figcaption>
        <button class="del" data-pdel="${i}">刪除</button></figure>`).join('')}</div>`;

  const checked = () => [...wrap.querySelectorAll('input[data-pi]:checked')].map(c => +c.dataset.pi);
  const removeAt = idx => idx.slice().sort((a,b) => b-a)
        .forEach(i => { dropPhoto(state.pool[i]); state.pool.splice(i,1); });

  $('#poolAssign').onclick = () => {
    const t = state.assets[+$('#poolTarget').value];
    if (!t) return;
    const picked = checked().sort((a,b) => a-b);
    if (!picked.length) return alert('請先勾選要指派的照片。');
    const room = MAX_PHOTOS - t.photos.length;
    if (room <= 0)
      return alert(`「${t['設備編號'] || t['設備名稱']}」已經有 ${MAX_PHOTOS} 張照片了。\n`
                 + '請先在下方表格按照片上的 × 移除一張，再指派。');
    const take = picked.slice(0, room);
    if (picked.length > room)
      alert(`一項最多 ${MAX_PHOTOS} 張照片，這次只指派前 ${room} 張，其餘留在未配對區。`);
    for (const i of take){ const p = state.pool[i]; p.pinned = true; p.detached = false; t.photos.push(p); }
    take.slice().sort((a,b) => b-a).forEach(i => state.pool.splice(i,1));
    t.photos.sort((x,y) => x.name.localeCompare(y.name,'zh-Hant',{numeric:true}));
    render();
  };
  $('#poolDel').onclick = () => {
    const picked = checked();
    if (!picked.length) return alert('請先勾選要刪除的照片。');
    if (!confirm(`確定刪除勾選的 ${picked.length} 張照片？`)) return;
    removeAt(picked); render();
  };
  $('#poolClear').onclick = () => {
    if (!confirm(`確定清除全部 ${state.pool.length} 張未配對照片？`)) return;
    state.pool.forEach(dropPhoto); state.pool = []; render();
  };
  wrap.querySelector('.pool').onclick = e => {
    const b = e.target.closest('button[data-pdel]');
    if (!b) return;
    removeAt([+b.dataset.pdel]); render();
  };
}

/**
 * 預覽單一項的成品。直接用產出 PDF 的那份繪圖程式（drawChrome）畫在 canvas 上，
 * 再把照片疊到對應的位置，所以看到的就是實際會印出來的樣子。
 */
async function preview(a){
  $('#dlgTitle').textContent = '預覽 — ' + (a['設備名稱'] || a['設備編號'] || '');

  const S = PREVIEW_SCALE;
  const cv = document.createElement('canvas');
  cv.width = Math.round(PG.W * S);
  cv.height = Math.round(PG.H * S);
  cv.style.cssText = 'width:100%;max-width:640px;display:block;margin:0 auto;'
                   + 'border:1px solid var(--line);border-radius:4px';
  const ctx = cv.getContext('2d');
  drawChrome(ctx, a, S);

  // 照片畫在與 PDF 相同的矩形位置
  const L = pageLayout(a);
  for (let k = 0; k < L.pics.length; k++){
    const pic = L.pics[k];
    const cellTop = L.top + ROW_H * 4 + (k ? L.phH[0] : 0);
    const x = TBL.X + (TBL.W - pic.w) / 2;
    const y = cellTop + (L.phH[k] - pic.h) / 2;
    try{
      const bmp = await createImageBitmap(pic.src.blob);
      ctx.drawImage(bmp, x * S, y * S, pic.w * S, pic.h * S);
      bmp.close();
    }catch{ /* 照片壞掉就留白，不影響其他內容 */ }
  }

  $('#dlgBody').replaceChildren(cv);
  $('#dlg').showModal();
}
