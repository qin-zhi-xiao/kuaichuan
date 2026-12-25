/* agent.wxss 浮层与元件 Apple 化：描边 -> 阴影，大圆角 */
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'src', 'pages', 'agent', 'agent.wxss');
// 文件是 CRLF 行尾：先归一化成 LF 再匹配，改完恢复 CRLF，避免全部匹配落空
const raw = fs.readFileSync(file, 'utf8');
const isCRLF = raw.includes('\r\n');
let s = raw.replace(/\r\n/g, '\n');

const reps = [
  // 抽屉：去描边改阴影
  [
`.drawer {
  position: fixed; left: 0; top: 0; width: 560rpx; height: 100%;
  background: var(--c-surface); border-right: 1rpx solid var(--c-line);
  transform: translateX(-100%); transition: transform .22s ease;
  z-index: 50; display: flex; flex-direction: column;
}`,
`.drawer {
  position: fixed; left: 0; top: 0; width: 560rpx; height: 100%;
  background: var(--c-surface); box-shadow: var(--shadow-pop);
  transform: translateX(-100%); transition: transform .22s ease;
  z-index: 50; display: flex; flex-direction: column;
}`],
  // 选择器浮层：大圆角 + 阴影
  [
`.picker {
  position: fixed; left: 0; right: 0; bottom: 0; max-height: 70vh;
  background: var(--c-surface); border-top: 1rpx solid var(--c-line);
  border-radius: 24rpx 24rpx 0 0; z-index: 70;`,
`.picker {
  position: fixed; left: 0; right: 0; bottom: 0; max-height: 70vh;
  background: var(--c-surface); box-shadow: var(--shadow-pop);
  border-radius: 32rpx 32rpx 0 0; z-index: 70;`],
  // 文件预览层
  [
`.fv {
  position: fixed; left: 0; right: 0; top: 8vh; bottom: 8vh;
  background: var(--c-surface); border: 1rpx solid var(--c-line); border-radius: 24rpx;
  z-index: 90; display: flex; flex-direction: column;
  margin: 0 24rpx; overflow: hidden;
}`,
`.fv {
  position: fixed; left: 0; right: 0; top: 8vh; bottom: 8vh;
  background: var(--c-surface); box-shadow: var(--shadow-pop); border-radius: 32rpx;
  z-index: 90; display: flex; flex-direction: column;
  margin: 0 24rpx; overflow: hidden;
}`],
  // 顶栏：白底
  [
`.topbar {
  display: flex; align-items: center; padding: 20rpx 24rpx;
  border-bottom: 1rpx solid var(--c-line-3); background: var(--c-bg);
}`,
`.topbar {
  display: flex; align-items: center; padding: 20rpx 24rpx;
  border-bottom: 1rpx solid var(--c-line-3); background: var(--c-surface);
}`],
  // 代码块：浅灰内嵌面，去描边
  [
`.fv-code {
  flex: 1; background: var(--ag-code-bg); border: 1rpx solid var(--c-line-3); border-radius: var(--r-md);
  padding: 16rpx; min-height: 0;
}`,
`.fv-code {
  flex: 1; background: var(--ag-code-bg); border-radius: var(--r-md);
  padding: 16rpx; min-height: 0;
}`],
  // chip 文件标签：胶囊
  [
`.chip {
  font-size: var(--fs-xs);
  color: var(--c-info);
  background: var(--ag-bubble);
  border: 1rpx solid var(--c-line-2);
  border-radius: var(--r-sm);
  padding: 4rpx 12rpx;
  word-break: break-all;
}`,
`.chip {
  font-size: var(--fs-xs);
  color: var(--c-text-2);
  background: var(--c-surface);
  border: 1rpx solid var(--c-line-2);
  border-radius: var(--r-full);
  padding: 6rpx 16rpx;
  word-break: break-all;
}`],
  // 预览层底部按钮
  [
`.fv-copy { background: var(--c-text); color: var(--c-bg); }
.fv-done { background: var(--ag-bubble-2); color: var(--c-text-2); border: 1rpx solid var(--c-line-2); }`,
`.fv-copy { background: var(--c-invert-bg); color: var(--c-invert-text); font-weight: 600; }
.fv-done { background: var(--c-surface-2); color: var(--c-text-2); }`],
];

let n = 0;
for (const [a, b] of reps) {
  if (s.includes(a)) { s = s.replace(a, b); n++; }
  else { console.log('未匹配: ' + a.slice(0, 60).replace(/\n/g, ' ')); }
}
fs.writeFileSync(file, isCRLF ? s.replace(/\n/g, '\r\n') : s, 'utf8');
console.log(`agent.wxss 完成 ${n}/${reps.length} 处（行尾 ${isCRLF ? 'CRLF' : 'LF'} 已保持）`);
