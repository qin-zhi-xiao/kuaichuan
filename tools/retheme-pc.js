/* pc 页 Apple 化：卡片去描边加阴影；深色截图加投影包边；序号圆点改黑底白字 */
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'src', 'pages', 'pc', 'pc.wxss');
const raw = fs.readFileSync(file, 'utf8');
const isCRLF = raw.includes('\r\n');
let s = raw.replace(/\r\n/g, '\n');

const reps = [
  // 截图：深色图在浅色页上要「浮起来」，用阴影 + 发丝边
  [`.pc-img {
  width: 100%;
  padding-bottom: 151.17%;`,
   `.pc-img {
  width: 100%;
  padding-bottom: 151.17%;
  box-shadow: var(--shadow-pop);`],
  // 卡片：去描边
  [`.pc-card {
  margin-top: var(--sp-3);
  padding: 26rpx 26rpx;
  background: var(--c-surface);
  border: 1rpx solid var(--c-line);
  border-radius: var(--r-lg);
  box-sizing: border-box;
}`,
   `.pc-card {
  margin-top: var(--sp-3);
  padding: 28rpx;
  background: var(--c-surface);
  box-shadow: var(--shadow-card);
  border-radius: var(--r-lg);
  box-sizing: border-box;
}`],
  // 序号圆点：黑底白字（黑白灰体系里的强调）
  [`.pc-num {
  flex: 0 0 auto;
  width: 44rpx;
  height: 44rpx;
  line-height: 44rpx;
  text-align: center;
  border-radius: 22rpx;
  background: var(--c-info-soft);
  border: 1rpx solid var(--c-info-line);
  color: var(--c-info-strong);
  font-size: var(--fs-sm);
  font-weight: 700;
  margin-right: var(--sp-3);
}`,
   `.pc-num {
  flex: 0 0 auto;
  width: 44rpx;
  height: 44rpx;
  line-height: 44rpx;
  text-align: center;
  border-radius: var(--r-full);
  background: var(--c-invert-bg);
  color: var(--c-invert-text);
  font-size: var(--fs-sm);
  font-weight: 600;
  margin-right: var(--sp-3);
}`],
];

let n = 0;
for (const [a, b] of reps) {
  if (s.includes(a)) { s = s.replace(a, b); n++; }
  else console.log('  未匹配: ' + a.slice(0, 50).replace(/\n/g, ' '));
}
fs.writeFileSync(file, isCRLF ? s.replace(/\n/g, '\r\n') : s, 'utf8');
console.log(`pc.wxss 完成 ${n}/${reps.length} 处`);
