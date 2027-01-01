'use strict';
// 版本与拓展性一致性闸门：单一事实来源 = pc/Cargo.toml 的 version。
// 用法：node tools/check-versions.cjs  （任何一项不一致都以退出码 1 结束）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const p = (...a) => path.join(ROOT, ...a);
const read = (...a) => fs.readFileSync(p(...a), 'utf8');
const json = (...a) => JSON.parse(read(...a));
const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(p(f))).digest('hex');

const version = /^version\s*=\s*"([^"]+)"/m.exec(read('pc', 'Cargo.toml'))?.[1];
if (!version) { console.error('FAIL 无法从 pc/Cargo.toml 读取 version'); process.exit(1); }

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const has = (file, needle) => read(...file.split('/')).includes(needle);

console.log('单一事实来源: pc/Cargo.toml = ' + version + '\n');

// --- 1. 版本号声明 ---
const pkgs = [
  ['cloud/kuaichuan-fn/package.json', (j) => j.version],
  ['cloud/kuaichuan-relay/package.json', (j) => j.version],
  ['cloud/kuaichuan-relay/package-lock.json', (j) => j.version],
  ['cloud/kuaichuan-relay/package-lock.json', (j) => j.packages?.['']?.version],
];
for (const [f, get] of pkgs) {
  const v = get(json(...f.split('/')));
  check('版本 ' + f + (get.length > 1 ? '' : ''), v === version, v === version ? 'ok' : `实际 ${v}`);
}

// --- 2. 文档里的"当前版本" ---
check('README 当前工作区版本', /当前工作区\s*\|\s*\*\*v([^*]+)\*\*/.exec(read('README.md'))?.[1] === version);
check('README 分发链接', has('README.md', `kuaichuan-v${version}-win64.zip`) && has('README.md', `kuaichuan-v${version}.exe`));
check('CODEBUDDY 版本段落', has('CODEBUDDY.md', `已统一为 ${version}`));

// --- 3. 发布产物 ---
for (const f of [`releases/kuaichuan-v${version}.exe`, `releases/kuaichuan-v${version}-win64.zip`]) {
  check('产物存在 ' + f, fs.existsSync(p(f)));
}
const exes = [
  'pc/target/release/kuaichuan.exe',
  'dist/kuaichuan.exe',
  'releases/kuaichuan.exe',
  `releases/kuaichuan-v${version}.exe`,
].filter((f) => fs.existsSync(p(f)));
const hashes = [...new Set(exes.map(md5))];
check('exe 产物 md5 一致 (' + exes.length + ' 处)', hashes.length === 1, hashes.join(' , '));

// Rust 用 env!("CARGO_PKG_VERSION")，版本串会编进二进制
const bin = fs.readFileSync(p('pc/target/release/kuaichuan.exe'));
check('exe 内含版本串', bin.includes(Buffer.from(version, 'ascii')), version);

// --- 4. 拓展性：新模块必须挂进 main.rs ---
const mods = new Set([...read('pc/src/main.rs').matchAll(/^mod\s+(\w+)\s*;/gm)].map((m) => m[1]));
const top = fs.readdirSync(p('pc/src')).filter((f) => f.endsWith('.rs') && f !== 'main.rs');
for (const f of top) check('模块已接入 main.rs: ' + f, mods.has(f.slice(0, -3)));

// --- 5. 打包脚本默认 Label 跟着版本走 ---
check('打包脚本默认版本', /Label\s*=\s*'([^']+)'/.exec(read('tools/package-candidate.ps1'))?.[1] === version);

// The miniapp has its own build number; only its desktop download tracks Cargo.
const pageVersion = (page, key) => new RegExp(`\\b${key}:\\s*'([^']+)'`)
  .exec(read('src', 'pages', page, page + '.js'))?.[1];
const build = pageVersion('index', 'build');
check('首页与账号页小程序版本一致', build && build === pageVersion('account', 'version'), build);
check('小程序下载页电脑端版本', /var ver = '([^']+)'/.exec(read('src/pages/pc/pc.js'))?.[1] === version);
const canonical = read('tools/start-candidate.cmd').replace(/\r\n/g, '\n');
for (const file of ['releases/启动快传.cmd', 'releases/start-kuaichuan.cmd', 'dist/launch.cmd']) {
  const script = read(file).replace(/\r\n/g, '\n');
  check('原生启动 ' + file, !/set\s+\/p|--code\b|--app=|https?:\/\//i.test(script)
    && (file.startsWith('dist/') || script === canonical));
}

// --- 输出 ---
for (const r of results) console.log((r.ok ? 'OK   ' : 'FAIL ') + r.name + (r.detail ? '  -> ' + r.detail : ''));
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 项通过`);
if (bad.length) process.exit(1);
