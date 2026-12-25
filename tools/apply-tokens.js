// 批量把 wxml 里的硬编码色值/字号/间距换成 tokens 变量
const fs = require('fs');

const files = process.argv.slice(2);

const colorMap = [
  ['#e0846f', 'var(--c-danger)'],
  ['#8b9199', 'var(--c-text-3)'],
  ['#6b7178', 'var(--c-text-4)'],
  ['#5a6068', 'var(--c-text-5)'],
  ['#4d535a', 'var(--c-text-4)'],
  ['#5fd08a', 'var(--c-accent)'],
  ['#c9a227', 'var(--c-warn)'],
  ['#3a4048', 'var(--c-text-5)'],
  ['#1f242c', 'var(--c-surface-3)'],
];

const fsMap = [
  ['17rpx', 'var(--fs-xs)'],
  ['19rpx', 'var(--fs-xs)'],
  ['20rpx', 'var(--fs-xs)'],
  ['18rpx', 'var(--fs-xs)'],
  ['22rpx', 'var(--fs-sm)'],
  ['23rpx', 'var(--fs-sm)'],
  ['24rpx', 'var(--fs-sm)'],
  ['25rpx', 'var(--fs-base)'],
  ['26rpx', 'var(--fs-base)'],
  ['27rpx', 'var(--fs-md)'],
  ['28rpx', 'var(--fs-md)'],
];

const spMap = [
  ['4rpx', 'var(--sp-1)'],
  ['6rpx', 'var(--sp-1)'],
  ['8rpx', 'var(--sp-1)'],
  ['10rpx', 'var(--sp-2)'],
  ['12rpx', 'var(--sp-2)'],
  ['14rpx', 'var(--sp-3)'],
  ['16rpx', 'var(--sp-3)'],
  ['18rpx', 'var(--sp-3)'],
  ['20rpx', 'var(--sp-4)'],
  ['24rpx', 'var(--sp-5)'],
  ['26rpx', 'var(--sp-5)'],
  ['28rpx', 'var(--sp-6)'],
  ['32rpx', 'var(--sp-7)'],
  ['36rpx', 'var(--sp-7)'],
  ['40rpx', 'var(--sp-8)'],
];

// 只替换跟在这些属性后面的尺寸值，避免误伤 width/height/padding 等
const propRe = /(margin-top|margin-bottom|margin-left|margin-right|font-size|border-radius)\s*:\s*/g;

for (const f of files) {
  let s = fs.readFileSync(f, 'utf8');

  // 颜色：直接全局换
  for (const [from, to] of colorMap) {
    s = s.split(from).join(to);
  }

  // 字号/间距：只换属性位置的值
  s = s.replace(propRe, m => m);
  for (const [from, to] of [...fsMap, ...spMap]) {
    const re = new RegExp('(margin-top|margin-bottom|margin-left|margin-right|font-size|border-radius)\\s*:\\s*' + from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
    s = s.replace(re, (m, prop) => prop + ':' + to);
  }

  fs.writeFileSync(f, s, 'utf8');
  console.log('done:', f);
}
