from docx import Document
d = Document(r"C:\Users\覃庆培\AppData\Local\Temp\kc-notice\附件2.docx")
print("=== 段落 ===")
for i, p in enumerate(d.paragraphs):
    t = p.text.strip()
    if t:
        print(f"[{i}] style={p.style.name!r}  {t[:80]}")
print("\n=== 表格 ===", len(d.tables))
for ti, tb in enumerate(d.tables):
    print(f"-- table{ti}: {len(tb.rows)}行 x {len(tb.columns)}列")
    for ri, row in enumerate(tb.rows[:14]):
        cells = [c.text.strip().replace("\n","/")[:30] for c in row.cells]
        print(f"   r{ri}: {cells}")
