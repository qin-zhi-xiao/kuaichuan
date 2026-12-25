import os

SRC = 'src'
EXP = 'chk/plat/export/x'


def walk(root):
    out = {}
    for d, _, fs in os.walk(root):
        for f in fs:
            if f.endswith('.bak'):
                continue
            p = os.path.join(d, f)
            rel = os.path.relpath(p, root).replace(os.sep, '/')
            out[rel] = p
    return out


s = walk(SRC)
e = walk(EXP)
diff, miss, extra = [], [], []
for k, p in sorted(s.items()):
    if k not in e:
        miss.append(k)
        continue
    a = open(p, 'rb').read()
    b = open(e[k], 'rb').read()
    if a != b:
        diff.append((k, len(a), len(b)))
for k in sorted(e):
    if k not in s:
        extra.append(k)

print('本地文件数', len(s), '平台文件数', len(e))
print('缺失:', miss or '无')
print('多出:', extra or '无')
print('内容不一致:', diff or '无')
