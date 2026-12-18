#!/usr/bin/env node
/**
 * 推送后地面真相复核：把平台导出的 zip 解压，与本地 src/ 逐文件逐字节比对。
 *   node tools/verify-export.js
 * 排除：project.config.json / project.private.config.json（平台自己生成）
 *      pages/pc/img/console.jpg（本地专用素材，未推送，见 check-manifest.js）
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const EXP = path.join(ROOT, 'chk', 'plat', 'export');
const ZIP = path.join(EXP, '快传.zip');
const UNZ = path.join(EXP, 'verify');

// 平台导出 zip 里 app.json / app.wxss 等在根，但可能有嵌套目录，先解压再定位
if (fs.existsSync(UNZ)) fs.rmSync(UNZ, { recursive: true, force: true });
fs.mkdirSync(UNZ, { recursive: true });
execSync(`powershell -NoProfile -Command "Expand-Archive -Path '${ZIP}' -DestinationPath '${UNZ}' -Force"`, { stdio: 'inherit' });

// 找到真正的 src 根（含 app.json 的那一层）
function findRoot(dir) {
  if (fs.existsSync(path.join(dir, 'app.json'))) return dir;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const r = findRoot(path.join(dir, e.name));
      if (r) return r;
    }
  }
  return null;
}
const platRoot = findRoot(UNZ);
if (!platRoot) { console.error('❌ 导出包里找不到 app.json'); process.exit(1); }
console.log('平台根目录: ' + path.relative(ROOT, platRoot));

const IGNORE = new Set(['project.config.json', 'project.private.config.json']);
const LOCAL_ONLY = new Set(['pages/pc/img/console.jpg']);

// 本地旧备份：没推上平台，也不该参与比对（未被 git 跟踪，删除不可恢复，先留着）
const isBak = f => /\.(bak|pre-tokens)$/.test(f);

function walk(dir, rel, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(path.join(dir, e.name), relPath, out);
    else if (!IGNORE.has(e.name)) out.push(relPath);
  }
  return out;
}

const platFiles = walk(platRoot, '', []).filter(f => !isBak(f));
const srcFiles = walk(SRC, '', []).filter(f => !LOCAL_ONLY.has(f) && !isBak(f));

const norm = s => s.replace(/\r\n/g, '\n').replace(/\s+$/, '');
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

let same = 0;
const diffs = [];
const onlyPlat = [];
const onlySrc = [];

// 平台有、本地没有（正常：平台生成的配置文件已排除）
for (const f of platFiles) if (!srcFiles.includes(f)) onlyPlat.push(f);
for (const f of srcFiles) {
  if (!platFiles.includes(f)) { onlySrc.push(f); continue; }
  const a = norm(read(path.join(platRoot, f)));
  const b = norm(read(path.join(SRC, f)));
  if (a === b) same++;
  else diffs.push({ f, platLen: a ? a.length : 0, srcLen: b ? b.length : 0 });
}

console.log(`\n平台文件 ${platFiles.length} 个 / 本地比对文件 ${srcFiles.length} 个`);
console.log(`✅ 一致 ${same} 个`);

if (onlySrc.length) {
  console.log(`\n❌ 本地有但平台缺失（${onlySrc.length}）：`);
  onlySrc.forEach(f => console.log('   ' + f));
}
if (onlyPlat.length) {
  console.log(`\n⚠️  平台多出（${onlyPlat.length}）：`);
  onlyPlat.forEach(f => console.log('   ' + f));
}
if (diffs.length) {
  console.log(`\n❌ 内容不一致（${diffs.length}）：`);
  diffs.forEach(d => console.log(`   ${d.f}  平台 ${d.platLen} 字符 / 本地 ${d.srcLen} 字符`));
}

const ok = !onlySrc.length && !diffs.length;
console.log(ok ? '\n✅ 平台代码与本地 src 完全一致' : '\n❌ 存在差异，需要处理');
process.exit(ok ? 0 : 1);
