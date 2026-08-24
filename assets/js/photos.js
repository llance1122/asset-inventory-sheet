/* ============================================================================
 * photos.js — 佐證照片的匯入、壓縮與自動配對
 * ----------------------------------------------------------------------------
 * 提供：wireDrop / addPhotos / makePhoto / dropPhoto / requestPhotosFor / addPhotosToAsset / rematchAll
 * 依賴：core.js
 * ==========================================================================*/

/** 讓一個區塊同時支援「點擊選檔」與「拖放」，選到的檔案交給 cb。 */
function wireDrop(zone, input, cb){
  zone.onclick = () => input.click();
  input.onchange = () => { cb([...input.files]); input.value = ''; };
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('hot'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('hot'));
  zone.addEventListener('drop', async e => {
    e.preventDefault(); zone.classList.remove('hot');
    cb(await filesFromDrop(e.dataTransfer));
  });
}
/** 從拖放事件取出所有檔案，資料夾會遞迴展開（拖整個照片資料夾就靠這個）。 */
async function filesFromDrop(dt){
  const items = [...(dt.items || [])];
  const entries = items.map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async entry => {
    if (entry.isFile) out.push(await new Promise(r => entry.file(r)));
    else if (entry.isDirectory){
      const rd = entry.createReader();
      for(;;){
        const batch = await new Promise(r => rd.readEntries(r));
        if (!batch.length) break;
        for (const e of batch) await walk(e);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

/** 壓縮照片：等比例縮到長邊上限並轉成 JPEG。
 *  同時會依 EXIF 轉正，手機直拍的照片才不會躺著。 */
async function shrink(file){
  const maxPx = Math.max(400, +$('#optMaxPx').value || 1600);
  const q = Math.min(0.95, Math.max(0.3, +$('#optQuality').value || 0.75));
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxPx / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const cv = new OffscreenCanvas(w, h);
  cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const blob = await cv.convertToBlob({ type: 'image/jpeg', quality: q });
  return { blob, w, h };
}
/** 不壓縮時仍需要知道原始像素尺寸（排版要算長寬比）。 */
async function rawSize(file){
  const bmp = await createImageBitmap(file);
  const r = { w: bmp.width, h: bmp.height }; bmp.close(); return r;
}

/** 匯入一批照片：壓縮後放進未配對區，接著跑一次自動配對。 */
async function addPhotos(files){
  files = files.filter(f => /^image\//.test(f.type) || /\.(jpe?g|png)$/i.test(f.name));
  if (!files.length) return;
  const bar = $('#photoBar'); bar.style.display = 'block';
  const compress = $('#optCompress').checked;
  let done = 0;
  for (const f of files.sort((a,b) => a.name.localeCompare(b.name, 'zh-Hant', {numeric:true}))){
    const p = await makePhoto(f, compress);
    if (p) state.pool.push(p);
    done++; bar.firstElementChild.style.width = (done / files.length * 100) + '%';
    if (done % 4 === 0) await new Promise(r => setTimeout(r));
  }
  rematchAll();
  bar.style.display = 'none'; bar.firstElementChild.style.width = '0';
  render();
}

/** File → 內部使用的 photo 物件；讀不了的檔案回傳 null。 */
async function makePhoto(f, compress = $('#optCompress').checked){
  let blob = f, dim;
  try{
    if (compress){ const r = await shrink(f); blob = r.blob; dim = r; }
    else dim = await rawSize(f);
  }catch{ return null; }
  return { name: f.name, blob, w: dim.w, h: dim.h,
           url: URL.createObjectURL(blob), mtime: f.lastModified };
}
/** 丟棄一張照片並釋放它佔用的記憶體。 */
function dropPhoto(p){ if (p && p.url) URL.revokeObjectURL(p.url); }

/* ── 直接補照片給某一項資產（表格裡空格的「＋」）────────────────────────
   render.js 呼叫 requestPhotosFor(i) 打開檔案選取，
   app.js 在使用者選完檔案後呼叫 addPhotosToAsset()。               */

let pickFor = -1;                     // 記住「＋」是按在哪一列

/** 打開檔案選取視窗，選完的照片會加到第 i 項資產。 */
function requestPhotosFor(i){
  pickFor = i;
  $('#filePick').click();
}

/** 把使用者選的檔案加到先前記住的那一項資產（超過上限只取得下的名額）。 */
async function addPhotosToAsset(files){
  const a = state.assets[pickFor];
  if (!a || !files.length) return;
  const room = MAX_PHOTOS - a.photos.length;
  if (room <= 0) return alert(`一項最多 ${MAX_PHOTOS} 張照片，請先移除一張。`);
  if (files.length > room) alert(`一項最多 ${MAX_PHOTOS} 張，只會加入前 ${room} 張。`);
  for (const f of files.slice(0, room)){
    const p = await makePhoto(f);
    if (p){ p.pinned = true; a.photos.push(p); }   // pinned：不會被自動配對搬走
  }
  render();
}

/**
 * 重新配對所有照片。配對依據是「照片檔名含有該項的設備編號」。
 *
 * 會刻意保留使用者的手動決定：
 *   pinned   的照片留在原位，不會被搬走
 *   detached 的照片留在未配對區，不會被自動配回去
 */
function rematchAll(){
  // 收回「自動配對」的照片重新分配，讓新匯入的清單也能吃到舊照片。
  // 手動指派過的（pinned）留在原位不動，手動移除過的（detached）不再自動配回去。
  for (const a of state.assets){
    const keep = a.photos.filter(p => p.pinned);
    state.pool.push(...a.photos.filter(p => !p.pinned));
    a.photos = keep;
  }
  const uniq = new Map();
  for (const p of state.pool) uniq.set(p.url, p);
  state.pool = [...uniq.values()];

  const byNo = state.assets.filter(a => key(a['設備編號'])).map(a => [key(a['設備編號']), a])
                 .sort((x,y) => y[0].length - x[0].length);   // 長編號優先，避免短號誤吃
  const left = [];
  for (const p of state.pool){
    if (p.detached){ left.push(p); continue; }
    const k = key(p.name);
    const hit = byNo.find(([no]) => k.includes(no));
    // 額滿的資產不再吃照片，多的留在未配對區讓人工決定
    if (hit && hit[1].photos.length < MAX_PHOTOS) hit[1].photos.push(p);
    else left.push(p);
  }
  state.pool = left;
  for (const a of state.assets){
    a.photos.sort((x,y) => x.name.localeCompare(y.name, 'zh-Hant', {numeric:true}));
    if ($('#optDate').checked && a.photos.length)
      a['盤點日期'] = rocToday(new Date(a.photos[0].mtime));
  }
}
