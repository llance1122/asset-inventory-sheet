# -*- coding: utf-8 -*-
"""把「固定資產盤點表」PDF 轉成資產清單 CSV（給命令列批次流程用）。

網頁工具本身已經能直接讀 PDF，這支只有在想用 batch.py 走純命令列時才需要。

用法：
    python pdf2csv.py 盤點表.pdf
    python pdf2csv.py 盤點表.pdf -o 清單.csv --keeper 王小明 --ext 1234

對應關係：
    中文名稱 → 設備名稱      資產編號 → 設備編號
    存放位置 → 放置位置      數量統一填 1

只支援有文字層的 PDF（從財產系統直接匯出的就是）。掃描件請重新匯出一份。
"""
from __future__ import annotations

import argparse
import csv
import os
import re
import sys

import pdftext

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

OUT_FIELDS = ["設備名稱", "數量", "設備編號", "保管人", "分機", "放置位置", "盤點日期"]

# 各欄位的起始 x，用「佔頁寬的比例」表示，因此和紙張大小無關。
COLS = {
    "項次": (0.000, 0.030),
    "編號": (0.030, 0.100),
    "單位": (0.100, 0.145),
    "名稱": (0.145, 0.230),
    "規格": (0.230, 0.400),
    "序號": (0.400, 0.600),
    "日期": (0.600, 0.700),
    "位置": (0.700, 0.850),
}
# 資產編號：英數為主，但實際資料出現過 * 這類符號（例如 35295700*S）
NO_RE = re.compile(r"^[0-9A-Z][0-9A-Z*\-/.#_]{5,19}$")
BODY_TOP, BODY_BOTTOM = 0.17, 0.90   # 表格主體佔頁高的範圍
KEEPER_X = (0.40, 0.60)              # 頁首保管人欄位的 x 範圍
KEEPER_RE = re.compile(r"^([A-Za-z]\d{6,12})(.+)$")   # 例如 D000000166謝炳順


def keeper_of_page(page_items, w, h):
    """從頁首找出這一頁的保管人，回傳 (員編, 姓名)；找不到回傳 ("", "")。"""
    for i in page_items:
        if i["y"] / h >= BODY_TOP:
            continue
        if not (KEEPER_X[0] <= i["x"] / w < KEEPER_X[1]):
            continue
        m = KEEPER_RE.match(i["text"].strip())
        if m:
            return m.group(1), m.group(2).strip()
    return "", ""


def group_keepers(rows):
    """依保管人彙整，供 --list 顯示。同一人分散在不同頁段會合併。"""
    g = {}
    for r in rows:
        k = r["_keeperId"] or r["_keeper"] or "(未標示)"
        d = g.setdefault(k, {"id": r["_keeperId"], "name": r["_keeper"], "count": 0, "pp": []})
        d["count"] += 1
        if not d["pp"] or d["pp"][-1] != r["_page"]:
            d["pp"].append(r["_page"])
    for d in g.values():
        out, pp = [], d["pp"]
        i = 0
        while i < len(pp):
            a = pp[i]
            while i + 1 < len(pp) and pp[i + 1] == pp[i] + 1:
                i += 1
            out.append(str(a) if a == pp[i] else f"{a}-{pp[i]}")
            i += 1
        d["pages"] = ", ".join(out)
    return sorted(g.values(), key=lambda d: d["pp"][0])


def parse_pages(text: str, max_page: int) -> set:
    """解析 "1-62, 70, 80-85" 這種頁數字串。"""
    want = set()
    for part in re.split(r"[,，\s]+", text.strip()):
        if not part:
            continue
        m = re.fullmatch(r"(\d+)(?:\s*[-–~到]\s*(\d+))?", part)
        if not m:
            raise SystemExit(f"看不懂頁數「{part}」，格式請用 1-62 或 3,5,10-12")
        a = int(m.group(1)); b = int(m.group(2)) if m.group(2) else a
        if a < 1 or b > max_page or a > b:
            raise SystemExit(f"頁數「{part}」超出範圍（本檔共 {max_page} 頁）")
        want.update(range(a, b + 1))
    return want


def col_of(x: float, page_w: float):
    f = x / page_w
    for name, (a, b) in COLS.items():
        if a <= f < b:
            return name
    return None


def parse(pdf: str) -> list[dict]:
    items, pages = pdftext.extract(pdf)
    if len(items) < 10:
        raise SystemExit(
            "這份 PDF 讀不到文字（可能是掃描件）。\n"
            "請回財產系統重新匯出一份 PDF，或改用網頁工具的「手動新增」。")

    rows = []
    for pg, (w, h) in enumerate(pages):
        # 只取表格主體，濾掉頁首標題與頁尾的「主管:／經辦:」
        on_page = [i for i in items if i["page"] == pg]
        kid, kname = keeper_of_page(on_page, w, h)
        page = sorted((i for i in on_page if BODY_TOP <= i["y"] / h <= BODY_BOTTOM),
                      key=lambda i: (i["y"], i["x"]))
        anchors = [[i["y"], i["text"].strip(), {}] for i in page
                   if col_of(i["x"], w) == "編號" and NO_RE.match(i["text"].strip())]
        if not anchors:
            continue
        for i in page:
            c = col_of(i["x"], w)
            if c in (None, "項次", "編號"):
                continue
            owner = None
            for a in anchors:                      # 歸屬於最後一個起點不晚於本行的資料列
                if i["y"] >= a[0] - i["size"] * 0.6:
                    owner = a
                else:
                    break
            if owner is not None:
                owner[2].setdefault(c, []).append((i["y"], i["text"].strip()))
        for _y, no, cells in anchors:
            join = lambda k: "".join(t for _, t in sorted(cells.get(k, [])))
            rows.append({
                "設備名稱": join("名稱"), "數量": "1", "設備編號": no,
                "保管人": kname, "分機": "", "放置位置": join("位置"), "盤點日期": "",
                "_page": pg + 1, "_keeperId": kid, "_keeper": kname,
            })
    return rows


def main():
    ap = argparse.ArgumentParser(description="固定資產盤點表 PDF → 資產清單 CSV")
    ap.add_argument("pdf", help="盤點表 PDF")
    ap.add_argument("-o", "--out", default="資產清單.csv")
    ap.add_argument("--keeper", default="", help="保管人（PDF 讀不到時才用）")
    ap.add_argument("--only", default="", help="只要這些保管人，逗號分隔，可用姓名或員編")
    ap.add_argument("--pages", default="", help="只要這些頁，例如 1-62 或 3,5,10-12")
    ap.add_argument("--list", action="store_true", help="只列出保管人與頁碼，不輸出 CSV")
    ap.add_argument("--ext", default="", help="分機（帶入每一項）")
    args = ap.parse_args()

    rows = parse(args.pdf)

    if args.list:
        for g in group_keepers(rows):
            print(f"  {g['name'] or '(未標示)':<10} {g['id']:<12} {g['count']:>5} 項   第 {g['pages']} 頁")
        return

    if args.pages:
        want = parse_pages(args.pages, max(r["_page"] for r in rows))
        rows = [r for r in rows if r["_page"] in want]
    if args.only:
        keys = {k.strip() for k in args.only.split(",") if k.strip()}
        rows = [r for r in rows if r["_keeper"] in keys or r["_keeperId"] in keys]
    if not rows:
        raise SystemExit("篩選後沒有任何資料。用 --list 看有哪些保管人。")

    seen, uniq = set(), []
    for r in rows:
        if r["設備編號"] in seen:
            continue
        seen.add(r["設備編號"])
        r["保管人"] = r["保管人"] or args.keeper
        r["分機"] = args.ext
        uniq.append(r)

    with open(args.out, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=OUT_FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(uniq)

    print(f"讀到 {len(uniq)} 項資產 → {args.out}")
    for r in uniq[:5]:
        print(f"    {r['設備編號']}  {r['設備名稱']}  @ {r['放置位置']}")


if __name__ == "__main__":
    main()
