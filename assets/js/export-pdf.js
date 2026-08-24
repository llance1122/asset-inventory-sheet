/* ============================================================================
 * export-pdf.js — 產生 PDF
 * ----------------------------------------------------------------------------
 * 提供：buildPdf(assets, onProgress) -> Blob / drawChrome() / pageLayout()
 * 依賴：core.js
 * ==========================================================================*/

let PDF_DPI = 200;   // 文字/表格線的點陣解析度，由「文字解析度」下拉選單控制
const PG = { W:595.276, H:841.89, MT:56.7 };            // A4，單位 pt（1pt = 20 twips）
const TBL = { X:89.6, W:425.25, COL:[212.6, 120.55, 92.1] };
const ROW_H = 28.35, TITLE_H = 26, CELL_PAD = 5.4, FS = 12, TITLE_FS = 16;
const PH_MAX_W = 414.3, PH_MAX_H = 233.1, PH_MIN_H = 180;

/** 算出這一頁的照片顯示尺寸與兩個照片列的高度（單位 pt）。 */
function pageLayout(a){
  const pics = a.photos.slice(0, MAX_PHOTOS).map(p => {
    const s = Math.min(PH_MAX_W / p.w, PH_MAX_H / p.h);
    return { src:p, w:p.w*s, h:p.h*s };
  });
  const phH = SLOTS.map(i => Math.max(PH_MIN_H, pics[i] ? pics[i].h + 4 : 0));
  return { pics, phH, top: PG.MT + TITLE_H };
}

/** 文字太長就逐步縮小字級直到塞得下（最小 8px），避免撐破欄位。 */
function fitText(ctx, text, maxW, size){
  let s = size;
  ctx.font = `${s}px "標楷體","DFKai-SB",serif`;
  while (ctx.measureText(text).width > maxW && s > 8){
    s -= 0.5;
    ctx.font = `${s}px "標楷體","DFKai-SB",serif`;
  }
  return text;
}

/**
 * 把一頁的標題、表格線、欄位文字畫到指定的 2D context 上（照片不畫）。
 * 產出 PDF 和畫面預覽共用同一份程式，所以預覽看到的就是實際會印出來的版面。
 *
 * @param ctx  2D 繪圖 context
 * @param a    這一項資產
 * @param S    縮放倍率（1 = 72dpi，也就是 PDF 的 pt）
 */
function drawChrome(ctx, a, S){
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, PG.W * S, PG.H * S);
  ctx.fillStyle = '#000'; ctx.strokeStyle = '#000';
  ctx.lineWidth = Math.max(1, 0.5 * S);
  ctx.textBaseline = 'middle';

  const L = pageLayout(a);
  const tw = TBL.W * S;

  // 標題
  ctx.textAlign = 'center';
  fitText(ctx, '資產自主盤點資料表', tw, TITLE_FS * S);
  ctx.fillText('資產自主盤點資料表', (PG.W / 2) * S, (PG.MT + TITLE_H * 0.55) * S);
  ctx.textAlign = 'left';

  // 各列的頂端 y（pt）
  const ys = [L.top, L.top + ROW_H, L.top + ROW_H*2, L.top + ROW_H*3, L.top + ROW_H*4];
  const yPh1 = ys[4] + L.phH[0], yEnd = yPh1 + L.phH[1];

  const line = (ax, ay, bx, by) => {
    ctx.beginPath(); ctx.moveTo(ax*S, ay*S); ctx.lineTo(bx*S, by*S); ctx.stroke();
  };
  // 橫線
  for (const y of [...ys, yPh1, yEnd]) line(TBL.X, y, TBL.X + TBL.W, y);
  // 外框直線
  line(TBL.X, ys[0], TBL.X, yEnd);
  line(TBL.X + TBL.W, ys[0], TBL.X + TBL.W, yEnd);
  // 內部直線
  line(TBL.X + TBL.COL[0], ys[0], TBL.X + TBL.COL[0], ys[3]);          // 第 1~3 列
  line(TBL.X + TBL.COL[0] + TBL.COL[1], ys[1], TBL.X + TBL.COL[0] + TBL.COL[1], ys[2]); // 第 2 列

  const g = f => a[f] || '';
  const put = (text, cx, cw, ri) => {
    const maxW = (cw - CELL_PAD * 2) * S;
    fitText(ctx, text, maxW, FS * S);
    ctx.fillText(text, (cx + CELL_PAD) * S, (ys[ri] + ROW_H / 2) * S);
  };
  put(`設備名稱：${g('設備名稱')}`, TBL.X, TBL.COL[0], 0);
  put(`數量：${g('數量')}`, TBL.X + TBL.COL[0], TBL.COL[1] + TBL.COL[2], 0);
  put(`設備編號：${g('設備編號')}`, TBL.X, TBL.COL[0], 1);
  put(`保管人：${g('保管人')}`, TBL.X + TBL.COL[0], TBL.COL[1], 1);
  put(`分機：${g('分機')}`, TBL.X + TBL.COL[0] + TBL.COL[1], TBL.COL[2], 1);
  put(`放置位置：${g('放置位置')}`, TBL.X, TBL.COL[0], 2);
  put(`盤點日期：${g('盤點日期')}`, TBL.X + TBL.COL[0], TBL.COL[1] + TBL.COL[2], 2);
  put('佐證照片：(必須能辨識設備資產編號、廠牌型號及全貌)', TBL.X, TBL.W, 3);
}

/** 把一頁的文字層畫成灰階點陣，供嵌進 PDF 用。回傳 {w, h, gray}。
 *  文字與線條都是黑白的，用 DeviceGray 就夠，體積只有 RGB 的三分之一。 */
function renderChrome(a, dpi){
  const S = (dpi || PDF_DPI) / 72;
  const W = Math.round(PG.W * S), H = Math.round(PG.H * S);
  const cv = new OffscreenCanvas(W, H);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  drawChrome(ctx, a, S);

  const px = ctx.getImageData(0, 0, W, H).data;
  const gray = new Uint8Array(W * H);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++)
    gray[j] = (px[i] * 77 + px[i+1] * 151 + px[i+2] * 28) >> 8;   // BT.601 亮度
  return { w: W, h: H, gray };
}

/** 直接讀 JPEG 檔頭取得寬高、色彩通道數與是否為 progressive。 */
function jpegMeta(u8){
  let i = 2;
  while (i < u8.length - 9){
    if (u8[i] !== 0xFF){ i++; continue; }
    const m = u8[i+1];
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)){ i += 2; continue; }
    const len = (u8[i+2] << 8) | u8[i+3];
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC)
      return { h:(u8[i+5] << 8) | u8[i+6], w:(u8[i+7] << 8) | u8[i+8],
               comps:u8[i+9], progressive:(m === 0xC2 || m === 0xC6 || m === 0xCA) };
    i += 2 + len;
  }
  return null;
}

/** PDF 的 DCTDecode 只吃 baseline 的灰階/RGB JPEG，其他一律重新編碼 */
async function pdfJpeg(blob){
  let u8 = new Uint8Array(await blob.arrayBuffer());
  let meta = jpegMeta(u8);
  if (!meta || meta.progressive || (meta.comps !== 1 && meta.comps !== 3)){
    const bmp = await createImageBitmap(blob);
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
    const re = await cv.convertToBlob({ type:'image/jpeg', quality:0.85 });
    u8 = new Uint8Array(await re.arrayBuffer());
    meta = jpegMeta(u8);
  }
  return { data:u8, ...meta };
}

/** zlib 壓縮（PDF 的 /FlateDecode 就是這個格式）。 */
async function zlib(u8){
  const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** PDF 數值：小數點後最多兩位，避免檔案被無意義的長浮點數撐大。 */
const N = n => (Math.round(n * 100) / 100).toString();

/**
 * 產生 PDF：每一項資產一頁 A4。
 *
 * 版面組成方式（不內嵌中文字型，檔案才不會多出十幾 MB）：
 *   1. 標題、表格線、欄位文字 → 用 canvas 畫成灰階點陣，以 FlateDecode 嵌入
 *   2. 佐證照片 → 原始 JPEG 位元組直接嵌入（DCTDecode），不重壓、不失真
 *
 * @param assets     要產出的資產陣列
 * @param onProgress 進度回呼，參數為 0~1
 * @returns PDF 的 Blob
 */
async function buildPdf(assets, onProgress){
  const enc = new TextEncoder();
  const objs = [null];                       // objs[id] = [Uint8Array, ...]
  const add = parts => { objs.push(parts); return objs.length - 1; };
  add(null); add(null);                      // 1 = Catalog、2 = Pages（最後補）

  const pageIds = [];
  for (let i = 0; i < assets.length; i++){
    const a = assets[i], L = pageLayout(a);

    const ch = renderChrome(a);
    const chId = add([
      enc.encode(`<< /Type /XObject /Subtype /Image /Width ${ch.w} /Height ${ch.h}`
        + ` /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length @ >>\nstream\n`),
      await zlib(ch.gray),
      enc.encode('\nendstream')
    ]);

    let ops = `q ${N(PG.W)} 0 0 ${N(PG.H)} 0 0 cm /Im0 Do Q\n`;
    const res = [`/Im0 ${chId} 0 R`];
    for (let k = 0; k < L.pics.length; k++){
      const pic = L.pics[k];
      const j = await pdfJpeg(pic.src.blob);
      const id = add([
        enc.encode(`<< /Type /XObject /Subtype /Image /Width ${j.w} /Height ${j.h}`
          + ` /ColorSpace /${j.comps === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8`
          + ` /Filter /DCTDecode /Length @ >>\nstream\n`),
        j.data, enc.encode('\nendstream')
      ]);
      const cellTop = L.top + ROW_H * 4 + (k ? L.phH[0] : 0);
      const x = TBL.X + (TBL.W - pic.w) / 2;
      const yTop = cellTop + (L.phH[k] - pic.h) / 2;
      ops += `q ${N(pic.w)} 0 0 ${N(pic.h)} ${N(x)} ${N(PG.H - yTop - pic.h)} cm /Im${k+1} Do Q\n`;
      res.push(`/Im${k+1} ${id} 0 R`);
    }

    const body = enc.encode(ops);
    const cId = add([enc.encode(`<< /Length ${body.length} >>\nstream\n`), body,
                     enc.encode('\nendstream')]);
    pageIds.push(add([enc.encode(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${N(PG.W)} ${N(PG.H)}]`
      + ` /Resources << /XObject << ${res.join(' ')} >> >> /Contents ${cId} 0 R >>`)]));

    if (onProgress) onProgress((i + 1) / assets.length * 0.95);
    await new Promise(r => setTimeout(r));
  }

  objs[1] = [enc.encode('<< /Type /Catalog /Pages 2 0 R >>')];
  objs[2] = [enc.encode(`<< /Type /Pages /Count ${pageIds.length}`
    + ` /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] >>`)];

  const out = []; let pos = 0;
  const put = u8 => { out.push(u8); pos += u8.length; };
  put(new Uint8Array([0x25,0x50,0x44,0x46,0x2D,0x31,0x2E,0x34,0x0A,
                      0x25,0xE2,0xE3,0xCF,0xD3,0x0A]));      // %PDF-1.4 + binary marker
  const offs = [];
  for (let id = 1; id < objs.length; id++){
    offs[id] = pos;
    put(enc.encode(`${id} 0 obj\n`));
    const parts = objs[id];
    // 串流物件的 /Length 先寫成 @，這裡用實際長度回填
    if (parts.length === 3){
      const head = new TextDecoder().decode(parts[0]).replace('/Length @', `/Length ${parts[1].length}`);
      put(enc.encode(head)); put(parts[1]); put(parts[2]);
    } else parts.forEach(put);
    put(enc.encode('\nendobj\n'));
    objs[id] = null;                                          // 盡早釋放記憶體
  }
  const xref = pos;
  let t = `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++)
    t += String(offs[id]).padStart(10, '0') + ' 00000 n \n';
  t += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  put(enc.encode(t));
  if (onProgress) onProgress(1);
  return new Blob(out, { type:'application/pdf' });
}
