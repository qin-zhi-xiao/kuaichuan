#!/usr/bin/env node
/**
 * 推送前完整性校验：比对 src/ 实际文件与 tools/manifest.json。
 *   node tools/check-manifest.js
 * 目的：防止「本地有、清单没有」导致线上缺文件（app.wxss @import 的 tokens.wxss 就差点漏）。
 * 注意：project.config.json / sitemap.json 等平台自动生成的文件不参与比对。
 */
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const SRC = path.resolve(__dirname, '..', 'src');
const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'manifest.json'), 'utf8'));

const IGNORE = new Set(['project.config.json', 'sitemap.json', 'package.json', '.gitkeep']);

// 电脑端说明页已改成文字和示例码，不再引用这张旧截图。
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

function fail(message) {
  ok = false;
  console.error('❌ ' + message);
}

// 单独校验教育版包，不依赖电脑端 exe 和云端构建产物。
if (inManifest.size !== manifest.files.filter(f => f.type === 'file').length) fail('清单中有重复文件');
for (const name of actualFiles) {
  if (!/^(?:[\w-]+\/)*[\w-]+\.(?:js|json|wxml|wxss)$/.test(name)) {
    fail('不是教育平台代码文件：' + name);
    continue;
  }
  const source = fs.readFileSync(path.join(SRC, name), 'utf8');
  if (name.endsWith('.js')) new vm.Script(source, {filename: name});
  if (name.endsWith('.json')) JSON.parse(source);
}
const pages = JSON.parse(fs.readFileSync(path.join(SRC, 'app.json'), 'utf8')).pages;
if (!Array.isArray(pages) || !pages.length) fail('app.json 缺少页面');
for (const page of Array.isArray(pages) ? pages : []) {
  for (const ext of ['.js', '.json', '.wxml', '.wxss']) {
    if (!inManifest.has(page + ext)) fail('页面缺少文件：' + page + ext);
  }
}
const build = /(?:^|\s)build:\s*['"]([\d.]+)['"]/.exec(fs.readFileSync(path.join(SRC,'pages/index/index.js'),'utf8'))?.[1];
const account = /(?:^|\s)version:\s*['"]([\d.]+)['"]/.exec(fs.readFileSync(path.join(SRC,'pages/account/account.js'),'utf8'))?.[1];
if (!build || build !== account) fail('首页与账号页版本不一致');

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

if (ok) console.log(`\n✅ 教育版 ${build}：${pages.length} 个页面，清单与源码一致`);
process.exit(ok ? 0 : 1);
