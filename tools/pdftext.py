# -*- coding: utf-8 -*-
"""從「有文字層」的 PDF 取出帶座標的文字（純標準函式庫）。

只處理常見的簡單情況：FlateDecode / ASCII85Decode 的內容串流、
Type0 + Identity-H + ToUnicode 的中文字型。掃描件（純圖片）會回傳空清單。

extract(path) -> (items, pages)
    items  : [{'page':int, 'x':float, 'y':float, 'size':float, 'text':str}, ...]
             y 已轉成「由上往下」，方便和 OCR 的座標系一致。
    pages  : [(width, height), ...]
"""
from __future__ import annotations

import base64
import re
import zlib

NUM = r"[-+]?[\d.]+"


# ── 基本物件存取 ────────────────────────────────────────────────
def _objects(data: bytes) -> dict[int, bytes]:
    out = {}
    for m in re.finditer(rb"(?<![0-9])(\d+)\s+(\d+)\s+obj(.*?)endobj", data, re.S):
        out[int(m.group(1))] = m.group(3)
    return out


def _stream_bytes(body: bytes) -> bytes | None:
    i = body.find(b"stream")
    if i < 0:
        return None
    s = body[i + 6:]
    s = s[1:] if s[:1] == b"\n" else (s[2:] if s[:2] == b"\r\n" else s)
    j = s.rfind(b"endstream")
    raw = s[:j] if j >= 0 else s
    head = body[:i]
    if b"ASCII85Decode" in head:
        t = raw.strip()
        if t.endswith(b"~>"):
            t = t[:-2]
        try:
            raw = base64.a85decode(t)
        except Exception:
            return None
    if b"FlateDecode" in head:
        try:
            raw = zlib.decompress(raw)
        except Exception:
            try:
                raw = zlib.decompressobj().decompress(raw)
            except Exception:
                return None
    return raw


# ── ToUnicode CMap ─────────────────────────────────────────────
def _cmap(text: str) -> dict[int, str]:
    m = {}
    for blk in re.findall(r"beginbfchar(.*?)endbfchar", text, re.S):
        for src, dst in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", blk):
            m[int(src, 16)] = _utf16(dst)
    for blk in re.findall(r"beginbfrange(.*?)endbfrange", text, re.S):
        for lo, hi, dst in re.findall(
                r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", blk):
            a, b, base = int(lo, 16), int(hi, 16), int(dst, 16)
            for k in range(a, min(b, a + 65535) + 1):
                m[k] = chr(base + k - a)
    return m


def _utf16(hexstr: str) -> str:
    b = bytes.fromhex(hexstr if len(hexstr) % 2 == 0 else "0" + hexstr)
    try:
        return b.decode("utf-16-be")
    except Exception:
        return ""


# ── 內容串流 ───────────────────────────────────────────────────
_TOKEN = re.compile(
    rb"<([0-9A-Fa-f\s]*)>\s*Tj"                                  # 1 hex string
    rb"|\[(.*?)\]\s*TJ"                                          # 2 array
    rb"|(" + NUM.encode() + rb")\s+(" + NUM.encode() + rb")\s+(TD|Td)"   # 3,4,5
    rb"|(" + NUM.encode() + rb"\s+" + NUM.encode() + rb"\s+" + NUM.encode()
        + rb"\s+" + NUM.encode() + rb"\s+(" + NUM.encode() + rb")\s+("
        + NUM.encode() + rb"))\s+Tm"                             # 6,7,8
    rb"|/\w+\s+(" + NUM.encode() + rb")\s+Tf"                     # 9
    rb"|(BT|ET|T\*)", re.S)


def _decode_hex(h: bytes, cmap: dict[int, str]) -> str:
    s = re.sub(rb"\s", b"", h).decode("latin-1")
    if len(s) % 4:
        s = s.ljust(len(s) + 4 - len(s) % 4, "0")
    return "".join(cmap.get(int(s[i:i+4], 16), "") for i in range(0, len(s), 4))


def _page_items(content: bytes, cmap: dict[int, str], page_h: float, page_no: int):
    items = []
    x = y = 0.0
    lx = ly = 0.0
    size = 12.0
    cur = None                       # 累積同一位置的連續 Tj
    def flush():
        nonlocal cur
        if cur and cur["text"].strip():
            items.append(cur)
        cur = None

    for m in _TOKEN.finditer(content):
        if m.group(1) is not None:                       # <...> Tj
            t = _decode_hex(m.group(1), cmap)
            if cur is None:
                cur = {"page": page_no, "x": x, "y": page_h - y, "size": size, "text": t}
            else:
                cur["text"] += t
        elif m.group(2) is not None:                     # [...] TJ
            parts = re.findall(rb"<([0-9A-Fa-f\s]*)>", m.group(2))
            t = "".join(_decode_hex(p, cmap) for p in parts)
            if cur is None:
                cur = {"page": page_no, "x": x, "y": page_h - y, "size": size, "text": t}
            else:
                cur["text"] += t
        elif m.group(5):                                 # Td / TD
            flush()
            lx += float(m.group(3)); ly += float(m.group(4))
            x, y = lx, ly
        elif m.group(6):                                 # Tm
            flush()
            lx = float(m.group(7)); ly = float(m.group(8))
            x, y = lx, ly
        elif m.group(9):                                 # Tf
            size = float(m.group(9))
        elif m.group(10):                                # BT / ET / T*
            flush()
            if m.group(10) != b"T*":
                lx = ly = 0.0
                x = y = 0.0
    flush()
    return items


def extract(path: str):
    data = open(path, "rb").read()
    objs = _objects(data)

    cmap = {}
    for body in objs.values():
        if b"/ToUnicode" in body:
            m = re.search(rb"/ToUnicode\s+(\d+)\s+0\s+R", body)
            if m and m.group(1) and int(m.group(1)) in objs:
                s = _stream_bytes(objs[int(m.group(1))])
                if s:
                    cmap.update(_cmap(s.decode("latin-1")))
    if not cmap:
        for n, body in objs.items():
            s = _stream_bytes(body)
            if s and b"begincmap" in s:
                cmap.update(_cmap(s.decode("latin-1")))

    kids = []
    for body in objs.values():
        if b"/Type/Pages" in body.replace(b" ", b"") or b"/Type /Pages" in body:
            m = re.search(rb"/Kids\s*\[(.*?)\]", body, re.S)
            if m:
                kids = [int(x) for x in re.findall(rb"(\d+)\s+0\s+R", m.group(1))]
                break
    if not kids:
        kids = [n for n, b in objs.items() if b"/Contents" in b]

    items, pages = [], []
    for i, pn in enumerate(kids):
        body = objs.get(pn, b"")
        mb = re.search(rb"/MediaBox\s*\[\s*(" + NUM.encode() + rb")\s+(" + NUM.encode()
                       + rb")\s+(" + NUM.encode() + rb")\s+(" + NUM.encode() + rb")", body)
        w, h = (float(mb.group(3)), float(mb.group(4))) if mb else (612.0, 792.0)
        pages.append((w, h))
        content = b""
        for cn in re.findall(rb"/Contents\s+(\d+)\s+0\s+R", body):
            s = _stream_bytes(objs.get(int(cn), b""))
            if s:
                content += s + b"\n"
        if content:
            items += _page_items(content, cmap, h, i)
    return items, pages


if __name__ == "__main__":
    import sys
    its, pgs = extract(sys.argv[1])
    print(f"pages={len(pgs)} size={pgs[0] if pgs else '?'} items={len(its)}")
    for it in its[:40]:
        print(f"p{it['page']} y={it['y']:7.1f} x={it['x']:7.1f} |{it['text']}|")
