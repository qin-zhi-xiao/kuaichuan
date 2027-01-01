// Local, offline UI smoke test. No user browser profile, login or platform data.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
require('./preview-tasks.cjs');

test('task center: offline navigation, read status, search, favorites and daily report', async t => {
  const browser = await chromium.launch({channel:'chrome', headless:true, chromiumSandbox:true});
  t.after(() => browser.close());
  for (const width of [320, 390, 768]) {
    await t.test(`${width}px`, async () => {
      const view = await browser.newPage({offline:true, viewport:{width,height:720}});
      view.setDefaultTimeout(3000);
      const errors = [];
      view.on('pageerror', e=>errors.push(e.message));
      view.on('request', req=>{if (!req.url().startsWith('file:')) errors.push('unexpected network request');});
      // Capture clipboard actions within the fixture only.
      await view.addInitScript(() => {
        Object.defineProperty(navigator,'clipboard',{value:{writeText:text=>{window.copied=text;}}});
      });
      await view.goto(pathToFileURL(path.resolve(__dirname,'../dist/edu-preview/tasks.html')).href);
      const cards = view.locator('.record');
      const click = text=>view.getByText(text,{exact:true}).click();
      const fits = async () => assert.ok(await view.evaluate(() =>
        [...document.querySelectorAll('body,.records,.record,.summary,.filters,.switcher,.report')]
          .every(el=>el.scrollWidth <= el.clientWidth + 1)));
      assert.equal(await cards.count(),4);
      await fits();
      await click('未读 1');
      await cards.first().click();
      await click('标为已读');
      assert.equal(await cards.count(),0);
      await click('全部');
      await view.locator('input').fill('两处');
      assert.equal(await cards.count(),1);
      await cards.first().click();
      await click('复制全文');
      assert.match(await view.evaluate(()=>window.copied),/两处单位不一致。[\s\S]*核对清单/);
      await click('消息');
      await click('☆ 仅看收藏');
      assert.equal(await cards.count(),1);
      await cards.first().click();
      await click('取消收藏');
      assert.equal(await cards.count(),0);
      await click('今日日报');
      await fits();
      view.once('dialog', modal=>modal.accept());
      await click('复制日报');
      assert.match(await view.evaluate(()=>window.copied),/任务日报/);
      await view.locator('select').selectOption('sample-b');
      assert.equal(await cards.count(),1);
      assert.match(await cards.first().innerText(),/社团活动/);
      await view.locator('select').selectOption('empty');
      assert.equal(await cards.count(),0);
      assert.match(await view.locator('main').innerText(),/还没有任务/);
      assert.deepEqual(errors,[]);
      await view.close();
    });
  }
});
