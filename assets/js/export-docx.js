/* ============================================================================
 * export-docx.js — 產生 Word (.docx)
 * ----------------------------------------------------------------------------
 * 提供：buildDocx(assets, onProgress) -> Blob
 * 依賴：core.js
 * ==========================================================================*/

const CRC = (() => { const t = new Uint32Array(256);
  for (let i=0;i<256;i++){ let c=i; for (let k=0;k<8;k++) c = c&1 ? 0xEDB88320^(c>>>1) : c>>>1; t[i]=c>>>0; }
  return t; })();
/** ZIP 檔案項目所需的 CRC-32 檢查碼。 */
function crc32(u8){ let c = 0xFFFFFFFF;
  for (let i=0;i<u8.length;i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0; }
/** raw deflate（ZIP 的壓縮方式 8）。瀏覽器不支援時回傳 null，改用不壓縮存放。 */
async function deflateRaw(u8){
  if (typeof CompressionStream === 'undefined') return null;
  const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
/**
 * 組出一個 zip 檔（.docx 就是 zip）。
 * @param entries [{ name, data:Uint8Array, store:bool }]，store=true 表示不壓縮（照片用）
 */
async function makeZip(entries){
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  for (const e of entries){
    const name = enc.encode(e.name);
    const crc = crc32(e.data);
    let body = e.data, method = 0;
    if (!e.store){ const z = await deflateRaw(e.data); if (z && z.length < e.data.length){ body = z; method = 8; } }
    const lh = new Uint8Array(30 + name.length), dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
    dv.setUint16(8, method, true); dv.setUint16(10, 0, true); dv.setUint16(12, 0x2821, true);
    dv.setUint32(14, crc, true); dv.setUint32(18, body.length, true);
    dv.setUint32(22, e.data.length, true); dv.setUint16(26, name.length, true);
    lh.set(name, 30);
    parts.push(lh, body);
    const ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true); cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true); cv.setUint16(14, 0x2821, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, body.length, true);
    cv.setUint32(24, e.data.length, true); cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true); ch.set(name, 46);
    central.push(ch);
    offset += lh.length + body.length;
  }
  const cdSize = central.reduce((s,c) => s + c.length, 0);
  const eocd = new Uint8Array(22), ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true); ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, eocd],
    { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

/* ══════════════ docx 產生 ══════════════ */
const FONT = '標楷體', MAX_W = 5263515, MAX_H = 2961005;
const rpr = sz => `<w:rPr><w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:hint="eastAsia"/>`
  + (sz ? `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>` : '') + '</w:rPr>';
const para = (txt, {align='left', sz=null, brk=false} = {}) =>
  `<w:p><w:pPr>${brk?'<w:pageBreakBefore/>':''}${align!=='left'?`<w:jc w:val="${align}"/>`:''}${rpr(sz)}</w:pPr>`
  + (txt ? `<w:r>${rpr(sz)}<w:t xml:space="preserve">${esc(txt)}</w:t></w:r>` : '') + '</w:p>';
const cell = (w, inner, span=1) =>
  `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span>1?`<w:gridSpan w:val="${span}"/>`:''}`
  + `<w:vAlign w:val="center"/></w:tcPr>${inner}</w:tc>`;
const PHOTO_ROW_MIN = 3600;   // 照片列最小高度（twips）：沒照片時仍留出可黏貼／手寫的空間
const trow = (cells, h, rule='exact') =>
  `<w:tr><w:trPr><w:cantSplit/>${h?`<w:trHeight w:hRule="${rule}" w:val="${h}"/>`:''}</w:trPr>${cells}</w:tr>`;
const picPara = (rid, cx, cy, id) =>
  `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>`
  + `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>`
  + `<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="Picture ${id}"/>`
  + `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>`
  + `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">`
  + `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
  + `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">`
  + `<pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr>`
  + `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
  + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`
  + `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`
  + `</wp:inline></w:drawing></w:r></w:p>`;
const TBL_PR = '<w:tblPr><w:tblW w:w="8505" w:type="dxa"/><w:tblInd w:w="-5" w:type="dxa"/><w:tblBorders>'
  + ['top','left','bottom','right','insideH','insideV']
      .map(e => `<w:${e} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('')
  + '</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0"'
  + ' w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>'
  + '<w:tblGrid><w:gridCol w:w="4252"/><w:gridCol w:w="2411"/><w:gridCol w:w="1842"/></w:tblGrid>';
const SECT = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1797"'
  + ' w:bottom="567" w:left="1797" w:header="851" w:footer="992" w:gutter="0"/>'
  + '<w:cols w:space="425"/><w:docGrid w:type="lines" w:linePitch="360"/></w:sectPr>';

/** 產生單一項資產的標題段落與表格（.docx 的 XML）。 */
function assetPage(a, pics, first, idBase){
  const g = f => a[f] || '';
  const rows = [
    trow(cell(4252, para(`設備名稱：${g('設備名稱')}`)) + cell(4253, para(`數量：${g('數量')}`), 2), 567),
    trow(cell(4252, para(`設備編號：${g('設備編號')}`)) + cell(2411, para(`保管人：${g('保管人')}`))
       + cell(1842, para(`分機：${g('分機')}`)), 567),
    trow(cell(4252, para(`放置位置：${g('放置位置')}`)) + cell(4253, para(`盤點日期：${g('盤點日期')}`), 2), 567),
    trow(cell(8505, para('佐證照片：(必須能辨識設備資產編號、廠牌型號及全貌)'), 3), 567),
    ...SLOTS.map(i => trow(cell(8505, pics[i]
        ? picPara(pics[i].rid, pics[i].cx, pics[i].cy, idBase + i) : para(''), 3),
        PHOTO_ROW_MIN, 'atLeast'))
  ];
  return para('資產自主盤點資料表', {align:'center', sz:32, brk:!first})
       + '<w:tbl>' + TBL_PR + rows.join('') + '</w:tbl>';
}

/**
 * 產生 Word (.docx)：每一項資產一頁，版面與原附件相同。
 * .docx 本身就是一個 zip，內容用 WordprocessingML 手工組出來，不需要任何函式庫。
 *
 * @param assets     要產出的資產陣列
 * @param onProgress 進度回呼，參數為 0~1
 * @returns .docx 的 Blob
 */
async function buildDocx(assets, onProgress){
  const enc = new TextEncoder();
  const media = [], rels = [
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
  ];
  const body = [];
  for (let i = 0; i < assets.length; i++){
    const a = assets[i], pics = [];
    for (const p of a.photos.slice(0, MAX_PHOTOS)){
      const n = media.length + 1, name = `image${n}.jpg`;
      media.push({ name, data: new Uint8Array(await p.blob.arrayBuffer()) });
      rels.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`);
      const s = Math.min(MAX_W / p.w, MAX_H / p.h);
      pics.push({ rid:`rId${n}`, cx: Math.round(p.w*s), cy: Math.round(p.h*s) });
    }
    body.push(assetPage(a, pics, i === 0, 1 + i*2));
    if (onProgress) onProgress((i+1) / assets.length * 0.7);
    if (i % 5 === 0) await new Promise(r => setTimeout(r));
  }
  const document =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    + ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
    + ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
    + ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>'
    + body.join('') + SECT + '</w:body></w:document>';

  const ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Default Extension="jpg" ContentType="image/jpeg"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>';
  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rIdDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + rels.join('') + '</Relationships>';
  const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
    + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:docDefaults><w:rPrDefault><w:rPr>'
    + `<w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}"/>`
    + '<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>'
    + '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>';

  const entries = [
    { name:'[Content_Types].xml', data: enc.encode(ct) },
    { name:'_rels/.rels', data: enc.encode(rootRels) },
    { name:'word/document.xml', data: enc.encode(document) },
    { name:'word/styles.xml', data: enc.encode(styles) },
    { name:'word/_rels/document.xml.rels', data: enc.encode(docRels) },
    ...media.map(m => ({ name:`word/media/${m.name}`, data: m.data, store: true }))
  ];
  if (onProgress) onProgress(0.85);
  return makeZip(entries);
}
