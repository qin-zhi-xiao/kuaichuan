# -*- coding: utf-8 -*-
"""打印指定表格单元格的完整文本（用于改稿前通读）。"""
import sys
from docx import Document


def main(path: str, table_index: int, rows: str) -> None:
    doc = Document(path)
    tb = doc.tables[table_index]
    want = {int(x) for x in rows.split(",")}
    for ri, row in enumerate(tb.rows):
        if ri not in want:
            continue
        print(f"########## 行 {ri}: {row.cells[0].text.strip()}")
        print(row.cells[1].text)
        print()


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]), sys.argv[3])
