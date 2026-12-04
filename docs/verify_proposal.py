from docx import Document
p = r"C:\Users\覃庆培\Documents\SCP_欧米茄协议\工作区\快传\docs\快传-作品创作说明.docx"
d = Document(p)
print("表格数:", len(d.tables))
t = d.tables[0]
print("行数:", len(t.rows))
for i, row in enumerate(t.rows):
    k = row.cells[0].text.strip().replace("\n","/")[:22]
    v = row.cells[1].text.strip().replace("\n"," | ")
    print(f"r{i:2d} [{k}] -> {len(v):4d}字  {v[:70]}")
