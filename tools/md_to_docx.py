# -*- coding: utf-8 -*-
"""把演示视频脚本 markdown 转成 docx（标题/表格/列表/引用），放到桌面。"""
import re
from docx import Document
from docx.shared import Pt

SRC = r"C:\Users\覃庆培\Documents\SCP_欧米茄协议\工作区\快传\docs\演示视频脚本.md"
DST = r"C:\Users\覃庆培\Desktop\快传-演示视频脚本.docx"


def add_table(doc, rows):
    cells = [[c.strip() for c in r.strip().strip("|").split("|")] for r in rows]
    if len(cells) >= 2 and all(set(c) <= set("-: ") for c in cells[1]):
        header, body = cells[0], cells[2:]
    else:
        header, body = cells[0], cells[1:]
    ncol = max(len(r) for r in [header] + body)
    t = doc.add_table(rows=0, cols=ncol)
    t.style = "Table Grid"
    hr = t.add_row().cells
    for i, h in enumerate(header):
        hr[i].text = h
        for p in hr[i].paragraphs:
            for r in p.runs:
                r.bold = True
    for row in body:
        rc = t.add_row().cells
        for i, c in enumerate(row[:ncol]):
            rc[i].text = re.sub(r"\*\*(.+?)\*\*", r"\1", c)
    return t


def main():
    text = open(SRC, encoding="utf-8").read()
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "微软雅黑"
    style.font.size = Pt(10.5)

    lines = text.split("\n")
    i = 0
    while i < len(lines):
        ln = lines[i].rstrip()
        if ln.startswith("|"):
            block = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                block.append(lines[i])
                i += 1
            add_table(doc, block)
            doc.add_paragraph("")
            continue
        s = re.sub(r"\*\*(.+?)\*\*", r"\1", ln)
        if s.startswith("### "):
            doc.add_heading(s[4:], level=3)
        elif s.startswith("## "):
            doc.add_heading(s[3:], level=2)
        elif s.startswith("# "):
            doc.add_heading(s[2:], level=1)
        elif s.startswith("> "):
            p = doc.add_paragraph(s[2:])
            p.style = doc.styles["Quote"]
        elif s.startswith("- "):
            doc.add_paragraph(s[2:], style="List Bullet")
        elif s.strip() in ("---", ""):
            pass
        else:
            doc.add_paragraph(s)
        i += 1
    doc.save(DST)
    print("saved", DST)


if __name__ == "__main__":
    main()
