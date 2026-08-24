# -*- coding: utf-8 -*-
"""批次產生資產自主盤點資料表。

適合幾百項一次跑完（不受瀏覽器記憶體限制），並可直接轉 PDF。

用法：
    python batch.py 清單.xlsx 照片資料夾
    python batch.py 清單.csv  照片資料夾 --split 50 --pdf
    python batch.py --template          # 產生 CSV 空白範本

照片配對規則：檔名（去掉符號、轉大寫後）只要含有該項的設備編號就自動歸位，
同一編號取檔名排序的前 2 張。例如 9G64T00740_1.jpg / 9G64T00740-全貌.jpg。

若已安裝 Pillow（pip install pillow），會自動把照片壓到長邊 1600px；
沒安裝則直接內嵌原檔（幾百張原始相機檔會讓 Word 檔非常大，建議先裝）。
"""
from __future__ import annotations

import argparse
import csv
import datetime
import io
import os
import re
import subprocess
import sys
import zipfile

import docxgen

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

FIELDS = docxgen.FIELDS
ALIAS = {
    "設備名稱": ["設備名稱", "財產名稱", "品名", "資產名稱", "名稱"],
    "數量": ["數量", "件數"],
    "設備編號": ["設備編號", "財產編號", "資產編號", "編號", "財產標籤"],
    "保管人": ["保管人", "保管人員", "使用人", "管理人"],
    "分機": ["分機", "分機號碼", "聯絡分機"],
    "放置位置": ["放置位置", "存放位置", "位置", "地點", "存放地點"],
    "盤點日期": ["盤點日期", "日期", "盤點日"],
}
IMG_EXT = (".jpg", ".jpeg", ".png")

try:
    from PIL import Image, ImageOps
    HAS_PIL = True
except ImportError:
    HAS_PIL = False


def norm(s) -> str:
    return re.sub(r"[\s　_\-()（）:：]", "", str(s or "")).lower()


def map_header(h):
    n = norm(h)
    for f, names in ALIAS.items():
        if any(norm(a) == n for a in names):
            return f
    for f, names in ALIAS.items():
        if n and any(norm(a) in n for a in names):
            return f
    return None


def roc_today() -> str:
    d = datetime.date.today()
    return f"{d.year - 1911}/{d.month:02d}/{d.day:02d}"


def key(s) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(s or "").upper())


# --------------------------------------------------------------------------
# 讀清單
# --------------------------------------------------------------------------
def col_index(ref: str) -> int:
    m = re.match(r"^([A-Z]+)", ref or "")
    if not m:
        return 0
    n = 0
    for ch in m.group(1):
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def read_xlsx(path: str) -> list[list[str]]:
    import xml.etree.ElementTree as ET

    NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    with zipfile.ZipFile(path) as z:
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            shared = ["".join(t.text or "" for t in si.iter(NS + "t")) for si in root]
        sheets = sorted(n for n in z.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", n))
        if not sheets:
            raise SystemExit("找不到工作表")
        root = ET.fromstring(z.read(sheets[0]))
    rows = []
    for row in root.iter(NS + "row"):
        cells = {}
        for c in row.iter(NS + "c"):
            i = col_index(c.get("r", ""))
            t = c.get("t")
            v = c.find(NS + "v")
            if t == "s" and v is not None:
                cells[i] = shared[int(v.text)] if int(v.text) < len(shared) else ""
            elif t == "inlineStr":
                node = c.find(NS + "is")
                cells[i] = "".join(x.text or "" for x in node.iter(NS + "t")) if node is not None else ""
            elif v is not None:
                cells[i] = v.text or ""
        if cells:
            rows.append([cells.get(i, "") for i in range(max(cells) + 1)])
    return [r for r in rows if any(str(c).strip() for c in r)]


def read_csv(path: str) -> list[list[str]]:
    with open(path, newline="", encoding="utf-8-sig") as f:
        sample = f.read(4096)
        f.seek(0)
        delim = "\t" if "\t" in sample.split("\n")[0] else ","
        return [r for r in csv.reader(f, delimiter=delim) if any(str(c).strip() for c in r)]


def load_assets(path: str) -> list[dict]:
    if path.lower().endswith(".pdf"):                 # 直接吃財產系統匯出的盤點表
        import pdf2csv
        out = []
        for r in pdf2csv.parse(path):
            r["盤點日期"] = r["盤點日期"] or roc_today()
            r["photos"] = []
            out.append(r)
        return out
    rows = read_xlsx(path) if path.lower().endswith(".xlsx") else read_csv(path)
    if not rows:
        raise SystemExit("清單是空的")
    head = [map_header(h) for h in rows[0]]
    if not any(head):
        raise SystemExit("第一列不是標題列。請確認含有「設備名稱／設備編號」等欄名。")
    out = []
    for r in rows[1:]:
        a = {f: "" for f in FIELDS}
        for f, v in zip(head, r):
            if f:
                a[f] = str(v).strip()
        if not any(a.values()):
            continue
        a.setdefault("數量", "")
        if not a["數量"]:
            a["數量"] = "1"
        if not a["盤點日期"]:
            a["盤點日期"] = roc_today()
        a["photos"] = []
        out.append(a)
    return out


# --------------------------------------------------------------------------
# 照片
# --------------------------------------------------------------------------
def collect_photos(folder: str) -> list[str]:
    found = []
    for root, _dirs, files in os.walk(folder):
        for fn in files:
            if fn.lower().endswith(IMG_EXT):
                found.append(os.path.join(root, fn))
    return sorted(found, key=lambda p: os.path.basename(p).lower())


def shrink(path: str, max_px: int, quality: int) -> bytes:
    data = open(path, "rb").read()
    if not HAS_PIL:
        return data
    try:
        im = Image.open(io.BytesIO(data))
        im = ImageOps.exif_transpose(im).convert("RGB")
        if max(im.size) > max_px:
            im.thumbnail((max_px, max_px), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality, optimize=True)
        return buf.getvalue() if buf.tell() < len(data) else data
    except Exception:
        return data


def match_photos(assets: list[dict], photos: list[str], max_px: int, quality: int):
    by_no = sorted(
        ((key(a["設備編號"]), a) for a in assets if key(a["設備編號"])),
        key=lambda x: -len(x[0]),          # 長編號優先，避免短號誤吃
    )
    unmatched = []
    for p in photos:
        k = key(os.path.basename(p))
        hit = next((a for no, a in by_no if no in k), None)
        if hit is None:
            unmatched.append(p)
        elif len(hit["photos"]) < 2:
            hit["photos"].append(p)
    total = sum(len(a["photos"]) for a in assets)
    print(f"  照片配對：{total} 張入表、{len(unmatched)} 張未配對")
    if unmatched:
        for p in unmatched[:10]:
            print(f"    未配對：{os.path.basename(p)}")
        if len(unmatched) > 10:
            print(f"    …另外還有 {len(unmatched)-10} 張")
    for a in assets:
        a["photos"] = [shrink(p, max_px, quality) for p in a["photos"]]
    return unmatched


# --------------------------------------------------------------------------
# 轉 PDF（呼叫本機 Word）
# --------------------------------------------------------------------------
def to_pdf(docx_path: str):
    ps = (
        "$w=New-Object -ComObject Word.Application; $w.Visible=$false; $w.DisplayAlerts=0; "
        f"try {{ $d=$w.Documents.Open('{docx_path}',$false,$true); "
        f"$d.ExportAsFixedFormat('{os.path.splitext(docx_path)[0]}.pdf',17); $d.Close(0) }} "
        "finally { $w.Quit() }"
    )
    try:
        subprocess.run(["powershell", "-NonInteractive", "-Command", ps], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print(f"  已輸出 PDF：{os.path.splitext(docx_path)[0]}.pdf")
    except Exception as e:
        print(f"  PDF 轉檔失敗（需要本機安裝 Word）：{e}")


TEMPLATE_HEADERS = ["設備名稱", "數量", "設備編號", "保管人", "分機", "放置位置", "盤點日期"]


def main():
    ap = argparse.ArgumentParser(description="批次產生資產自主盤點資料表")
    ap.add_argument("sheet", nargs="?", help="資產清單 .xlsx 或 .csv")
    ap.add_argument("photos", nargs="?", help="照片資料夾（會遞迴掃描）")
    ap.add_argument("-o", "--out", default="資產自主盤點資料表.docx", help="輸出檔名")
    ap.add_argument("--split", type=int, default=0, help="每 N 項切成一個檔（0 = 不切）")
    ap.add_argument("--max-px", type=int, default=1600, help="照片長邊上限（需 Pillow）")
    ap.add_argument("--quality", type=int, default=75, help="JPEG 品質（需 Pillow）")
    ap.add_argument("--pdf", action="store_true", help="產生後用 Word 轉成 PDF")
    ap.add_argument("--template", action="store_true", help="產生 CSV 空白範本後結束")
    args = ap.parse_args()

    if args.template:
        with open("資產清單範本.csv", "w", newline="", encoding="utf-8-sig") as f:
            w = csv.writer(f)
            w.writerow(TEMPLATE_HEADERS)
            w.writerow(["小兒類人型假體", "1", "9G64T00740", "蔡O O", "1234",
                        "第一醫學大樓12樓A區", "115/08/21"])
        print("已產生 資產清單範本.csv")
        return

    if not args.sheet:
        ap.print_help()
        return

    assets = load_assets(args.sheet)
    print(f"讀入 {len(assets)} 項資產")
    if not HAS_PIL:
        print("  提示：未安裝 Pillow，照片不會壓縮。建議先執行 pip install pillow")

    if args.photos:
        photos = collect_photos(args.photos)
        print(f"  掃到 {len(photos)} 張照片")
        match_photos(assets, photos, args.max_px, args.quality)

    missing = [a["設備編號"] or a["設備名稱"] for a in assets if len(a["photos"]) < 2]
    if missing:
        print(f"  [注意] 照片不足 2 張的有 {len(missing)} 項："
              + "、".join(missing[:10]) + ("…" if len(missing) > 10 else ""))

    base, ext = os.path.splitext(args.out)
    n = args.split if args.split > 0 else len(assets)
    for i in range(0, len(assets), n):
        chunk = assets[i:i + n]
        path = args.out if args.split <= 0 else f"{base}_第{i // n + 1}批{ext}"
        docxgen.build_docx(chunk, path)
        size = os.path.getsize(path) / 1048576
        print(f"  產出 {path}（{len(chunk)} 頁，{size:.1f} MB）")
        if args.pdf:
            to_pdf(os.path.abspath(path))


if __name__ == "__main__":
    main()
