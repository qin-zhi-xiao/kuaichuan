#!/usr/bin/env node
/**
 * 推送前完整性校验：比对 src/ 实际文件与 tools/manifest.json。
 *   node tools/check-manifest.js
 * 目的：防止「本地有、清单没有」导致线上缺文件（app.wxss @import 的 tokens.wxss 就差点漏）。
 * 注意：project.config.json / sitemap.json 等平台自动生成的文件不参与比对。
 */
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', 'src');
const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'manifest.json'), 'utf8'));

const IGNORE = new Set(['project.config.json', 'sitemap.json', 'package.json', '.gitkeep']);

// 本地专用素材：存在但不该推送（线上代码不引用）
// console.jpg 的内容已转成 base64 内嵌在 pages/pc/pc.wxss 的 .pc-img 里
// （教育平台 IDE 不支持上传图片文件），推上去只是白占 51KB。
const LOCAL_ONLY = new Set(['pages/pc/img/console.jpg']);

// 清单里的文件（相对路径）
const inManifest = new Set(
  manifest.files.filter(f => f.type === 'file').map(f => f.name)
);
const dirsInManifest = new Set(
  manifest.files.filter(f => f.type === 'dir').map(f => f.name)
);

// 实际遍历 src
const actualFiles = [];
const actualDirs = [];
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      actualDirs.push(relPath);
      walk(path.join(dir, e.name), relPath);
    } else if (!IGNORE.has(e.name) && !LOCAL_ONLY.has(relPath)
               && !e.name.endsWith('.pre-tokens') && !e.name.endsWith('.bak')) {
      actualFiles.push(relPath);
    }
  }
})(SRC, '');

const missing = actualFiles.filter(f => !inManifest.has(f));   // 本地有、清单无
const extra = [...inManifest].filter(f => !actualFiles.includes(f)); // 清单有、本地无
const dirMissing = actualDirs.filter(d => !dirsInManifest.has(d));

let ok = true;
console.log(`清单文件 ${inManifest.size} 个 / 实际文件 ${actualFiles.length} 个`);

if (missing.length) {
  ok = false;
  console.log('\n❌ 本地有但清单缺失（线上会缺文件）：');
  missing.forEach(f => console.log('   ' + f));
}
if (extra.length) {
  ok = false;
  console.log('\n❌ 清单有但本地不存在（推送会失败）：');
  extra.forEach(f => console.log('   ' + f));
}
if (dirMissing.length) {
  ok = false;
  console.log('\n❌ 目录未在清单声明：');
  dirMissing.forEach(d => console.log('   ' + d));
}

if (ok) console.log('\n✅ 清单与 src 完全一致，可以推送');
process.exit(ok ? 0 : 1);
