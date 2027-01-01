// Run `node tools/preview-tasks.cjs` to try the actual task page offline.
// Only the local work store and task page are included, never the network layer.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, 'src', name), 'utf8');
const out = path.join(root, 'dist/edu-preview/tasks.html');
const css = ['styles/tokens.wxss','app.wxss','pages/tasks/tasks.wxss'].map(read).join('\n')
  .replace(/@import\s+[^;]+;/g, '').replace(/^page\s*\{/gm, ':root {')
  .replace(/(\d+(?:\.\d+)?)rpx/g, 'calc($1 * var(--rpx))');
// Compile only expressions written in this repository's template. Insert runtime
// strings as text nodes, never as HTML or executable expressions.
const bindings = [];
const markup = read('pages/tasks/tasks.wxml').replace(/\{\{(.*?)\}\}/g, (_, expression) => {
  bindings.push(`({sections,section,filters,filter,favorites,query,selected,stats,rows,more,report,date,item,index})=>(${expression})`);
  return `__binding${bindings.length - 1}__`;
});

function preview(work, page, wx, expressions) {
  const host = document.querySelector('main');
  const template = document.querySelector('template');
  const picker = document.querySelector('select');
  const notice = document.querySelector('output');
  const storage = new Map();
  let toast;
  function message(text) {
    notice.textContent = text;
    clearTimeout(toast);
    toast = setTimeout(() => { notice.textContent = ''; }, 2000);
  }
  Object.assign(wx, {
    getStorageSync:key => structuredClone(storage.get(key)),
    setStorageSync:(key,value) => storage.set(key,structuredClone(value)),
    showModal:opts => opts.success({confirm:window.confirm(opts.title+'\n'+opts.content)}),
    showToast:opts => message(opts.title),
    setClipboardData:async opts => {
      try {
        await navigator.clipboard.writeText(opts.data);
        message('已复制');
      } catch { window.prompt('浏览器未允许直接复制，可在此复制：',opts.data); }
    },
    navigateBack:() => message('设备已切换')
  });
  const value = (text, data) => text.replace(/__binding(\d+)__/g, (_,i) => expressions[i](data) ?? '');
  function draw(parent, source, data) {
    let matched = false;
    for (const node of source.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.textContent.trim()) parent.append(value(node.textContent,data));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const attr = name => node.getAttribute(name);
      if (attr('wx:if') !== null) {
        matched = !!expressions[Number(attr('wx:if').match(/\d+/)[0])](data);
        if (!matched) continue;
      } else if (attr('wx:else') !== null && matched) continue;
      const loop = attr('wx:for');
      const contexts = loop ? expressions[Number(loop.match(/\d+/)[0])](data)
        .map((item,index)=>({...data,item,index})) : [data];
      for (const ctx of contexts) {
        if (node.localName === 'block') { draw(parent,node,ctx); continue; }
        const el = document.createElement(node.localName);
        for (const a of node.attributes) {
          if (a.name.startsWith('wx:')) continue;
          if (['catchtap','bindtap','bindinput'].includes(a.name)) {
            el.addEventListener(a.name==='bindinput'?'input':'click',e=>{
              if (a.name==='catchtap') e.stopPropagation();
              page[a.value]({currentTarget:el,detail:{value:el.value}});
            });
            if (a.name!=='bindinput') el.style.cursor='pointer';
          } else el.setAttribute(a.name,value(a.value,ctx));
        }
        draw(el,node,ctx);
        parent.append(el);
      }
    }
  }
  let queued = false;
  let lastSection = -1;
  page.setData = patch => {
    Object.assign(page.data,patch);
    if (queued) return;
    queued = true;
    queueMicrotask(()=>{
      queued = false;
      const top = host.querySelector('.records')?.scrollTop || 0;
      const input = host.querySelector('input');
      const cursor = input && input===document.activeElement ? input.selectionStart : null;
      host.replaceChildren();
      draw(host,template.content,page.data);
      const next = host.querySelector('input');
      if (next && cursor!==null) {
        next.focus({preventScroll:true});
        next.setSelectionRange(cursor,cursor);
      }
      if (page.data.section===lastSection) host.querySelector('.records').scrollTop = top;
      lastSection = page.data.section;
    });
  };

  function example(id,title,question,replies,status,age,starred=false) {
    const space = work.space();
    const start = Date.now() - age*1000;
    const time = new Date(start).toTimeString().slice(0,5);
    work.edit(space,id,c=>{c.agent='示例助手';c.title=title;},true);
    const job=work.begin(space,id,question,time);
    for (const text of replies) work.record(job,{role:'ai',text,time});
    if (status) work.record(job,null,status);
    work.edit(space,id,c=>{
      const task=c.messages[0].task;
      task.start=start;
      if (task.end) task.end=start+21000;
      task.unread=starred;
      if (starred) c.messages.at(-1).starred=true;
    });
  }
  storage.set('kc_device_code','sample-a');
  example('one','校园植物观察','把今天的观察记录整理成表格。',[],'',25);
  example('two','科学探究','帮我检查实验记录的单位。',['发现两处单位不一致。','已整理成核对清单。'],'done',95,true);
  example('three','读书笔记','汇总这周读完的章节。',['没有找到本周的笔记。'],'failed',180);
  example('four','小组展示','把讨论记录整理成发言提纲。',['连接中断，尚未收到最终回复。'],'unknown',300);
  storage.set('kc_device_code','sample-b');
  example('five','社团活动','为下周的社团活动整理物品清单。',['白板笔、便利贴、计时器。'],'done',50);
  const initial=structuredClone(page.data);
  function show() {
    storage.set('kc_device_code',picker.value);
    page.data=structuredClone(initial);
    lastSection=-1;
    page.onLoad({});
    page.onShow();
  }
  picker.onchange=()=>{page.onUnload();show();};
  show();
}

const html=`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>云上蓬莱 · 任务中心离线预览</title>
<style>
${css}
:root { --rpx:min(0.13333333vw,0.6px); }
body { margin:0 auto; max-width:450px; box-shadow:0 0 45px #0001; }
header { display:flex; align-items:center; justify-content:space-between; gap:8px; height:62px; padding:0 16px; background:white; }
small { display:block; font-size:12px; font-weight:400; color:var(--c-text-3); }
select { font:inherit; font-size:14px; color:inherit; border:0; padding:8px; border-radius:8px; background:var(--c-bg); }
view, scroll-view { display:block; }
scroll-view { overflow-y:auto; scrollbar-width:thin; }
.page { height:calc(100dvh - 62px); }
.switcher { flex-shrink:0; }
output:not(:empty) { position:fixed; left:50%; bottom:24px; transform:translateX(-50%); padding:10px 20px; background:#222; color:white; border-radius:18px; }
</style>
<header><strong>云上蓬莱 · 任务中心<small>离线预览 · 示例数据</small></strong>
<select aria-label="切换示例电脑"><option value="sample-a">书房电脑</option><option value="sample-b">笔记本</option><option value="empty">新设备</option></select></header>
<main></main><output role="status"></output><template>${markup}</template>
<script>
const wx={}, module={exports:{}};
let page;
function Page(definition){page=definition;}
function require(name){if(name==='../../utils/work.js')return module.exports;throw Error(name);}
${read('utils/work.js')}
${read('pages/tasks/tasks.js')}
(${preview.toString()})(module.exports,page,wx,[${bindings.join(',\n')}]);
</script></html>`;
fs.mkdirSync(path.dirname(out),{recursive:true});
fs.writeFileSync(out,html);
console.log(out);
