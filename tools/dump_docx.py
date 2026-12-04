# -*- coding: utf-8 -*-
"""打印 docx 的段落与表格结构（只读，用于定位要改的格子）。"""
import sys
from docx import Document


def main(path: str) -> None:
    doc = Document(path)
    print("=== 段落 ===")
    for i, p in enumerate(doc.paragraphs):
        t = p.text.strip()
        if t:
            print(f"[P{i}] ({p.style.name}) {t[:160]}")
    print("=== 表格 ===")
    for ti, tb in enumerate(doc.tables):
        print(f"-- 表 {ti}: {len(tb.rows)} 行 x {len(tb.columns)} 列")
        for ri, row in enumerate(tb.rows):
            cells = [c.text.strip().replace("\n", " / ")[:60] for c in row.cells]
            print(f"   [{ri}] " + " | ".join(cells))


if __name__ == "__main__":
    main(sys.argv[1])
