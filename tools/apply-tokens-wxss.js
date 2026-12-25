// 把 wxss 里的硬编码色值/字号/间距换成 tokens 变量
// 跳过 base64 图片数据，避免误替换
const fs = require('fs');

const files = process.argv.slice(2);

const colorMap = [
  ['#0b0c0e', 'var(--c-bg)'],
  ['#121418', 'var(--c-surface)'],
  ['#171a1f', 'var(--c-surface-2)'],
  ['#1f242c', 'var(--c-surface-3)'],
  ['#0d0f11', 'var(--c-inset)'],
  ['#0f1113', 'var(--c-surface)'],
  ['#0f1114', 'var(--c-surface)'],
  ['#23272e', 'var(--c-line)'],
  ['#2c3138', 'var(--c-line-2)'],
  ['#1d2027', 'var(--c-line-3)'],
  ['#1a1e24', 'var(--c-line-3)'],
  ['#232b36', 'var(--c-line-2)'],
  ['#14171b', 'var(--c-line-3)'],
  ['#e8eaed', 'var(--c-text)'],
  ['#c6cad0', 'var(--c-text-2)'],
  ['#b9bec4', 'var(--c-text-2)'],
  ['#8b9199', 'var(--c-text-3)'],
  ['#6b7178', 'var(--c-text-4)'],
  ['#5a6068', 'var(--c-text-5)'],
  ['#4d535a', 'var(--c-text-4)'],
  ['#5f656d', 'var(--c-text-4)'],
  ['#3a4048', 'var(--c-text-5)'],
  ['#5fd08a', 'var(--c-accent)'],
  ['#10171a', 'var(--c-accent-soft)'],
  ['#f0b429', 'var(--c-warn)'],
  ['#3a3226', 'var(--c-warn-line)'],
  ['#e0846f', 'var(--c-danger)'],
  ['#3a2226', 'var(--c-danger-line)'],
  ['#8fb4d9', 'var(--c-info)'],
];

const fsMap = [
  ['17rpx', 'var(--fs-xs)'], ['18rpx', 'var(--fs-xs)'],
  ['19rpx', 'var(--fs-xs)'], ['20rpx', 'var(--fs-xs)'],
  ['21rpx', 'var(--fs-sm)'], ['22rpx', 'var(--fs-sm)'],
  ['23rpx', 'var(--fs-sm)'], ['24rpx', 'var(--fs-sm)'],
  ['25rpx', 'var(--fs-base)'], ['26rpx', 'var(--fs-base)'],
  ['27rpx', 'var(--fs-md)'], ['28rpx', 'var(--fs-md)'],
  ['32rpx', 'var(--fs-lg)'], ['34rpx', 'var(--fs-lg)'],
  ['36rpx', 'var(--fs-xl)'], ['38rpx', 'var(--fs-xl)'],
  ['44rpx', 'var(--fs-2xl)'], ['48rpx', 'var(--fs-2xl)'],
  ['52rpx', 'var(--fs-3xl)'],
];

const spMap = [
  ['4rpx', 'var(--sp-1)'], ['6rpx', 'var(--sp-1)'], ['8rpx', 'var(--sp-1)'],
  ['10rpx', 'var(--sp-2)'], ['12rpx', 'var(--sp-2)'],
  ['14rpx', 'var(--sp-3)'], ['16rpx', 'var(--sp-3)'], ['18rpx', 'var(--sp-3)'],
  ['20rpx', 'var(--sp-4)'], ['24rpx', 'var(--sp-5)'], ['26rpx', 'var(--sp-5)'],
  ['28rpx', 'var(--sp-6)'], ['32rpx', 'var(--sp-7)'], ['36rpx', 'var(--sp-7)'],
  ['40rpx', 'var(--sp-8)'], ['48rpx', 'var(--sp-9)'],
];

const radMap = [
  ['6rpx', 'var(--r-sm)'], ['8rpx', 'var(--r-sm)'],
  ['10rpx', 'var(--r-md)'], ['12rpx', 'var(--r-md)'],
  ['16rpx', 'var(--r-lg)'], ['20rpx', 'var(--r-xl)'],
];

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

for (const f of files) {
  let s = fs.readFileSync(f, 'utf8');

  // 保护 base64 数据段
  const guards = [];
  s = s.replace(/data:[^)]+/g, m => {
    guards.push(m);
    return `__GUARD_${guards.length - 1}__`;
  });

  // 颜色全局替换
  for (const [from, to] of colorMap) {
    s = s.split(from).join(to);
  }

  // 字号
  for (const [from, to] of fsMap) {
    s = s.replace(new RegExp('(font-size\\s*:\\s*)' + esc(from), 'g'), '$1' + to);
  }
  // 间距（只换 margin 系列）
  for (const [from, to] of spMap) {
    s = s.replace(new RegExp('(margin(?:-(?:top|bottom|left|right))?\\s*:\\s*)' + esc(from), 'g'), '$1' + to);
  }
  // 圆角
  for (const [from, to] of radMap) {
    s = s.replace(new RegExp('(border-radius\\s*:\\s*)' + esc(from), 'g'), '$1' + to);
  }

  // 还原 base64
  s = s.replace(/__GUARD_(\d+)__/g, (m, i) => guards[Number(i)]);

  fs.writeFileSync(f, s, 'utf8');
  console.log('done:', f, '| base64 保护段:', guards.length);
}
