from docx import Document
p = r"C:\Users\覃庆培\Documents\SCP_欧米茄协议\工作区\快传\docs\快传-作品创作说明.docx"
d = Document(p)
t = d.tables[0]
print("列数:", len(t.columns), " 行数:", len(t.rows))
for i, row in enumerate(t.rows):
    tcs = row._tr.findall("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}tc")
    print(f"r{i} tc数={len(tcs)}  左={row.cells[0].text.strip()[:14]!r}  右={row.cells[-1].text.strip()[:30]!r}")
