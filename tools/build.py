# -*- coding: utf-8 -*-
"""把拆開的原始碼打包成單一個 HTML 檔。

平常開發改 index.html 和 assets/ 底下的檔案就好；
需要把工具寄給別人、或想確保雙擊一定能開時，執行這支產生單檔版：

    python tools/build.py

輸出：專案根目錄的「資產盤點表產生器.html」（可單獨複製給任何人使用）。
"""
from __future__ import annotations

import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "index.html")
OUT = os.path.join(ROOT, "資產盤點表產生器.html")

CSS_TAG = re.compile(r'[ \t]*<link\s+rel="stylesheet"\s+href="([^"]+)"\s*/?>\s*\n')
JS_TAG = re.compile(r'[ \t]*<script\s+src="([^"]+)"></script>\s*\n')


def read(rel: str) -> str:
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read().rstrip()


def main():
    html = open(SRC, encoding="utf-8").read()

    html = CSS_TAG.sub(lambda m: f"<style>\n{read(m.group(1))}\n</style>\n", html)

    scripts = JS_TAG.findall(html)
    if not scripts:
        raise SystemExit("index.html 裡找不到 <script src=...>，請確認檔案沒被改壞。")

    # 依原本的載入順序串成一個 <script>，第一個標籤換成內容、其餘刪掉
    merged = "<script>\n" + "\n\n".join(
        f"/* ===== {p} ===== */\n{read(p)}" for p in scripts
    ) + "\n</script>\n"

    first = True
    def repl(_m):
        nonlocal first
        if first:
            first = False
            return merged
        return ""
    html = JS_TAG.sub(repl, html)

    # 單檔版沒有外部檔案了，把說明用的註解換掉
    html = html.replace(
        "<!-- 一般 <script>（非 module），才能用 file:// 直接雙擊開啟。\n"
        "     載入順序即相依順序：core 最先、app 最後。 -->\n", "")

    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(html)
    print(f"已產生 {OUT}（{os.path.getsize(OUT)/1024:.0f} KB，含 {len(scripts)} 支 JS）")


if __name__ == "__main__":
    main()
