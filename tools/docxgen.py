# -*- coding: utf-8 -*-
"""資產自主盤點資料表 .docx 產生器（純標準函式庫，不需安裝任何套件）。

每一項資產產生一頁 A4，版面比照「附件-資產自主盤點資料表.docx」：
  標題（標楷體 16pt 置中）
  表格 8505 twips 寬，欄寬 4252 / 2411 / 1842
  4 列文字（固定列高 567 twips）+ 2 列佐證照片
"""
from __future__ import annotations

import io
import os
import struct
import zipfile
from xml.sax.saxutils import escape

FONT = "標楷體"
EMU_PER_INCH = 914400
TWIP_PER_INCH = 1440

# 照片最大顯示尺寸（沿用原檔的 5263515 x 2961005 EMU）
MAX_IMG_W = 5263515
MAX_IMG_H = 2961005


# --------------------------------------------------------------------------
# 圖片尺寸判讀（不依賴 Pillow）
# --------------------------------------------------------------------------
def image_size(data: bytes):
    """回傳 (width, height, ext)。支援 JPEG / PNG。"""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", data[16:24])
        return w, h, "png"
    if data[:2] == b"\xff\xd8":
        i = 2
        n = len(data)
        while i < n - 9:
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                i += 2
                continue
            seglen = struct.unpack(">H", data[i + 2:i + 4])[0]
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                h, w = struct.unpack(">HH", data[i + 5:i + 9])
                return w, h, "jpeg"
            i += 2 + seglen
        raise ValueError("無法解析 JPEG 尺寸")
    raise ValueError("僅支援 JPEG / PNG 圖片")


def fit_extent(px_w: int, px_h: int):
    """等比例縮放到版面允許的最大尺寸，回傳 (cx, cy) EMU。"""
    if px_w <= 0 or px_h <= 0:
        return MAX_IMG_W, MAX_IMG_H
    scale = min(MAX_IMG_W / px_w, MAX_IMG_H / px_h)
    return int(px_w * scale), int(px_h * scale)


# --------------------------------------------------------------------------
# WordprocessingML 片段
# --------------------------------------------------------------------------
def _rpr(size_half_pt: int | None = None) -> str:
    sz = f'<w:sz w:val="{size_half_pt}"/><w:szCs w:val="{size_half_pt}"/>' if size_half_pt else ""
    return (
        f'<w:rPr><w:rFonts w:ascii="{FONT}" w:eastAsia="{FONT}" w:hAnsi="{FONT}" '
        f'w:hint="eastAsia"/>{sz}</w:rPr>'
    )


def para(text: str, *, align: str = "left", size: int | None = None,
         page_break_before: bool = False) -> str:
    jc = f'<w:jc w:val="{align}"/>' if align != "left" else ""
    pbb = "<w:pageBreakBefore/>" if page_break_before else ""
    body = f"<w:r>{_rpr(size)}<w:t xml:space=\"preserve\">{escape(text)}</w:t></w:r>" if text else ""
    return f"<w:p><w:pPr>{pbb}{jc}{_rpr(size)}</w:pPr>{body}</w:p>"


def cell(width: int, content: str, gridspan: int = 1) -> str:
    gs = f'<w:gridSpan w:val="{gridspan}"/>' if gridspan > 1 else ""
    return (
        f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>{gs}'
        f'<w:vAlign w:val="center"/></w:tcPr>{content}</w:tc>'
    )


def row(cells: str, height: int | None = None, rule: str = "exact") -> str:
    trpr = "<w:trPr><w:cantSplit/>"
    if height:
        trpr += f'<w:trHeight w:hRule="{rule}" w:val="{height}"/>'
    trpr += "</w:trPr>"
    return f"<w:tr>{trpr}{cells}</w:tr>"


def picture_para(rid: str, cx: int, cy: int, idx: int) -> str:
    return (
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>'
        f'<wp:inline distT="0" distB="0" distL="0" distR="0">'
        f'<wp:extent cx="{cx}" cy="{cy}"/>'
        '<wp:effectExtent l="0" t="0" r="0" b="0"/>'
        f'<wp:docPr id="{idx}" name="Picture {idx}"/>'
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>'
        '</wp:cNvGraphicFramePr>'
        '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        f'<pic:nvPicPr><pic:cNvPr id="{idx}" name="Picture {idx}"/><pic:cNvPicPr/></pic:nvPicPr>'
        f'<pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/>'
        f'<a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
        '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
    )


TBL_BORDERS = (
    "<w:tblBorders>"
    + "".join(
        f'<w:{e} w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
        for e in ("top", "left", "bottom", "right", "insideH", "insideV")
    )
    + "</w:tblBorders>"
)

TBL_PR = (
    "<w:tblPr>"
    '<w:tblW w:w="8505" w:type="dxa"/>'
    '<w:tblInd w:w="-5" w:type="dxa"/>'
    + TBL_BORDERS
    + '<w:tblLayout w:type="fixed"/>'
    '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" '
    'w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>'
    "</w:tblPr>"
    '<w:tblGrid><w:gridCol w:w="4252"/><w:gridCol w:w="2411"/><w:gridCol w:w="1842"/></w:tblGrid>'
)

SECT_PR = (
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
    '<w:pgMar w:top="1134" w:right="1797" w:bottom="567" w:left="1797" '
    'w:header="851" w:footer="992" w:gutter="0"/>'
    '<w:cols w:space="425"/><w:docGrid w:type="lines" w:linePitch="360"/></w:sectPr>'
)

DOC_OPEN = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
    '<w:document '
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    "<w:body>"
)

PHOTO_ROW_MIN = 3600  # 照片列最小高度（twips），沒照片時仍留出可手寫/黏貼的空間
PHOTO_NOTE = "佐證照片：(必須能辨識設備資產編號、廠牌型號及全貌)"
TITLE = "資產自主盤點資料表"

FIELDS = ["設備名稱", "數量", "設備編號", "保管人", "分機", "放置位置", "盤點日期"]


def asset_page(a: dict, pics: list[tuple[str, int, int]], first: bool, idx_base: int) -> str:
    """產生單一資產的標題 + 表格。pics 為 [(rid, cx, cy), ...]。"""
    g = lambda k: str(a.get(k, "") or "")
    out = [para(TITLE, align="center", size=32, page_break_before=not first)]
    rows = [
        row(
            cell(4252, para(f"設備名稱：{g('設備名稱')}"))
            + cell(4253, para(f"數量：{g('數量')}"), gridspan=2),
            567,
        ),
        row(
            cell(4252, para(f"設備編號：{g('設備編號')}"))
            + cell(2411, para(f"保管人：{g('保管人')}"))
            + cell(1842, para(f"分機：{g('分機')}")),
            567,
        ),
        row(
            cell(4252, para(f"放置位置：{g('放置位置')}"))
            + cell(4253, para(f"盤點日期：{g('盤點日期')}"), gridspan=2),
            567,
        ),
        row(cell(8505, para(PHOTO_NOTE), gridspan=3), 567),
    ]
    for n in range(2):
        if n < len(pics):
            rid, cx, cy = pics[n]
            content = picture_para(rid, cx, cy, idx_base + n)
        else:
            content = para("")
        rows.append(row(cell(8505, content, gridspan=3), PHOTO_ROW_MIN, rule="atLeast"))
    out.append("<w:tbl>" + TBL_PR + "".join(rows) + "</w:tbl>")
    return "".join(out)


def build_docx(assets: list[dict], out_path: str) -> str:
    """assets: [{'設備名稱':..., ..., 'photos': [bytes 或 檔案路徑, ...]}, ...]"""
    media: list[tuple[str, bytes]] = []
    rels = [
        '<Relationship Id="rIdStyles" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
        'Target="styles.xml"/>'
    ]
    body: list[str] = []
    exts_used: set[str] = set()

    for i, a in enumerate(assets):
        pics = []
        for raw in (a.get("photos") or [])[:2]:
            data = raw if isinstance(raw, (bytes, bytearray)) else open(raw, "rb").read()
            try:
                w, h, ext = image_size(bytes(data))
            except ValueError:
                continue
            n = len(media) + 1
            name = f"image{n}.{'jpg' if ext == 'jpeg' else ext}"
            media.append((name, bytes(data)))
            exts_used.add("jpg" if ext == "jpeg" else ext)
            rid = f"rId{n}"
            rels.append(
                f'<Relationship Id="{rid}" '
                'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
                f'Target="media/{name}"/>'
            )
            cx, cy = fit_extent(w, h)
            pics.append((rid, cx, cy))
        body.append(asset_page(a, pics, first=(i == 0), idx_base=1 + i * 2))

    document = DOC_OPEN + "".join(body) + SECT_PR + "</w:body></w:document>"

    defaults = ['<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
                '<Default Extension="xml" ContentType="application/xml"/>']
    if "jpg" in exts_used:
        defaults.append('<Default Extension="jpg" ContentType="image/jpeg"/>')
    if "png" in exts_used:
        defaults.append('<Default Extension="png" ContentType="image/png"/>')
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + "".join(defaults)
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        "</Types>"
    )

    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rIdDoc" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/></Relationships>'
    )

    doc_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + "".join(rels)
        + "</Relationships>"
    )

    styles = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:docDefaults><w:rPrDefault><w:rPr>"
        f'<w:rFonts w:ascii="{FONT}" w:eastAsia="{FONT}" w:hAnsi="{FONT}"/>'
        '<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault>'
        "<w:pPrDefault><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/>"
        "</w:pPr></w:pPrDefault></w:docDefaults>"
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>'
        "</w:style></w:styles>"
    )

    os.makedirs(os.path.dirname(os.path.abspath(out_path)) or ".", exist_ok=True)
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", content_types)
        z.writestr("_rels/.rels", root_rels)
        z.writestr("word/document.xml", document)
        z.writestr("word/styles.xml", styles)
        z.writestr("word/_rels/document.xml.rels", doc_rels)
        for name, data in media:
            z.writestr(f"word/media/{name}", data, zipfile.ZIP_STORED)
    return out_path
