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
        page = sorted((i for i in items
                       if i["page"] == pg and BODY_TOP <= i["y"] / h <= BODY_BOTTOM),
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
                "保管人": "", "分機": "", "放置位置": join("位置"), "盤點日期": "",
            })
    return rows


def main():
    ap = argparse.ArgumentParser(description="固定資產盤點表 PDF → 資產清單 CSV")
    ap.add_argument("pdf", help="盤點表 PDF")
    ap.add_argument("-o", "--out", default="資產清單.csv")
    ap.add_argument("--keeper", default="", help="保管人（帶入每一項）")
    ap.add_argument("--ext", default="", help="分機（帶入每一項）")
    args = ap.parse_args()

    rows = parse(args.pdf)
    seen, uniq = set(), []
    for r in rows:
        if r["設備編號"] in seen:
            continue
        seen.add(r["設備編號"])
        r["保管人"], r["分機"] = args.keeper, args.ext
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
