// 只在本机保存。页面和异步回调都持有开始时的空间编号，不能跟着当前电脑漂移。
var INDEX = 'kc_local_spaces';
var listeners = [];
var active = {};
var viewed = null;
var seq = 0;

function uid() {
  return 'w' + Date.now().toString(36) + '_' + (++seq) + '_' + Math.random().toString(36).slice(2, 8);
}

function array(key) {
  var value = wx.getStorageSync(key);
  return Array.isArray(value) ? value : [];
}

function save(key, value) {
  try {
    wx.setStorageSync(key, value);
    return true;
  } catch (e) {
    wx.showToast({ title: '本地保存失败，请检查微信存储空间', icon: 'none' });
    return false;
  }
}

function space(readOnly) {
  var code = wx.getStorageSync('kc_device_code');
  if (!code) return '';
  var owner = (wx.getStorageSync('kc_user') || {}).uid || '';
  var list = array(INDEX);
  for (var i = 0; i < list.length; i++) {
    if (list[i].code === code && list[i].owner === owner) return list[i].id;
  }
  if (readOnly) return '';
  var id = uid();
  list.push({ id:id, code:code, owner:owner });
  return save(INDEX, list) ? id : '';
}

// 旧版没有记录每条对话的所属电脑。只将旧键关联到升级前选中的那一台，
// 不复制、不删除原数据；没有已选设备时不把来源未知的记录给新配对的电脑。
function migrate() {
  if (wx.getStorageSync(INDEX)) return;
  var code = wx.getStorageSync('kc_device_code');
  var owner = (wx.getStorageSync('kc_user') || {}).uid || '';
  var old = Array.isArray(wx.getStorageSync('kc_sessions')) || Array.isArray(wx.getStorageSync('kc_chats'));
  if (code && old) save(INDEX, [{id:'legacy', code:code, owner:owner}]);
}

function key(kind, id) { return 'kc_' + kind + (id === 'legacy' ? '' : '_' + id); }
function exists(id) { return !!id && array(INDEX).some(function (x) { return x.id === id && !!x.code; }); }
function detach(code) {
  var list = array(INDEX);
  var owner = (wx.getStorageSync('kc_user') || {}).uid || '';
  var changed = false;
  list.forEach(function (x) {
    if (x.code !== code || x.owner !== owner) return;
    // 解绑后不保留配对码，也不把旧记录分给将来使用相同配对码的设备。
    delete x.code;
    changed = true;
  });
  if (changed) save(INDEX, list);
}
function focus(id, chatId) {
  var view = viewed = {space:id, chat:chatId};
  return function () { if (viewed === view) viewed = null; };
}
function resetKeys() {
  var keys = [];
  array(INDEX).forEach(function (x) {
    if (/^w[a-z0-9_]+$/.test(x.id)) keys.push(key('sessions', x.id), key('chats', x.id));
  });
  return keys.concat(INDEX);
}
function watch(id, fn) {
  var item = {id:id, fn:fn};
  listeners.push(item);
  return function () { listeners = listeners.filter(function (x) { return x !== item; }); };
}
function notify(id, kind) {
  listeners.slice().forEach(function (x) { if (id === x.id) x.fn(kind); });
}
function tabs(id) { return id ? array(key('sessions', id)) : []; }
function setTabs(id, rows) {
  if (!exists(id) || !save(key('sessions', id), rows)) return false;
  notify(id, 'tabs');
  return true;
}
function chats(id) { return id ? array(key('chats', id)) : []; }
function find(rows, target) {
  for (var i = 0; i < rows.length; i++) if (rows[i].id === target) return rows[i];
}
// 打字时只保存草稿，不把整段聊天记录重新渲染到页面。
function saveDraft(id, chatId, text) {
  if (!exists(id)) return false;
  var rows = chats(id);
  var chat = find(rows, chatId);
  if (!chat) return false;
  chat.draft = text;
  return save(key('chats', id), rows);
}
function edit(id, chatId, change, create) {
  if (!exists(id)) return false;
  var rows = chats(id);
  var chat = find(rows, chatId);
  if (!chat) {
    if (!create) return false;
    chat = {id:chatId, agent:'', messages:[], preview:''};
    rows.unshift(chat);
  }
  if (change(chat) === false) return false;
  if (!save(key('chats', id), rows)) return false;
  notify(id, 'chats');
  return true;
}
function remove(id, chatId) {
  var rows = chats(id);
  var chat = find(rows, chatId);
  if (!exists(id) || !chat || running(chat)) return false;
  if (!save(key('chats', id), rows.filter(function (c) { return c.id !== chatId; }))) return false;
  notify(id, 'chats');
  return true;
}

function running(chat) {
  return chat && chat.messages.some(function (m) { return !!(m.task && active[m.id]); });
}
function begin(id, chatId, text, time) {
  var job = { space:id, chat:chatId, id:uid(), start:Date.now() };
  active[job.id] = job;
  var ok = edit(id, chatId, function (c) {
    if (running(c)) return false;
    c.messages.push({id:job.id, role:'me', text:text, time:time, task:{start:job.start}});
    c.draft = '';
    c.preview = text.slice(0, 36);
  });
  if (!ok) delete active[job.id];
  return ok ? job : null;
}

// 没有明确结果（例如小程序被关闭）不能算作成功，也不自动重发。
function record(job, message, state) {
  if (!job || active[job.id] !== job) return false;
  if (state) delete active[job.id];
  return edit(job.space, job.chat, function (c) {
    var prompt = find(c.messages, job.id);
    if (!prompt || !prompt.task || prompt.task.state) return false;
    if (message) {
      message.id = uid();
      message.replyTo = job.id;
      c.messages.push(message);
      c.preview = message.text.slice(0, 36);
    }
    if (state) {
      prompt.task.state = state;
      prompt.task.end = Date.now();
      prompt.task.unread = !viewed || viewed.space !== job.space || viewed.chat !== job.chat;
    }
  });
}

function markRead(id, chatId, taskId) {
  return edit(id, chatId, function (c) {
    var dirty = false;
    c.messages.forEach(function (m) {
      if ((!taskId || taskId === m.id) && m.task && m.task.unread) {
        m.task.unread = false;
        dirty = true;
      }
    });
    return dirty;
  });
}

var labels = { running:'进行中', done:'已完成', failed:'失败', unknown:'待核实' };
function pad(n) { return n < 10 ? '0' + n : String(n); }
function day(ms) {
  var d = new Date(ms);
  return d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate());
}
function duration(ms) {
  var s = Math.max(0, Math.floor(ms / 1000));
  return (s >= 60 ? Math.floor(s / 60) + '分' : '') + s % 60 + '秒';
}
function tasks(rows) {
  var out = [];
  rows.forEach(function (c) {
    var byId = Object.create(null);
    c.messages.forEach(function (m) {
      var task = m.replyTo && byId[m.replyTo];
      if (task && m.text) {
        // 同一轮可能有多段消息。结果事件有时会再次返回完整正文。
        if (!task.result || m.text === task.result) task.result = m.text;
        else task.result += '\n\n' + m.text;
      }
      if (!m.task) return;
      var t = m.task;
      var state = t.state || (active[m.id] ? 'running' : 'unknown');
      var elapsed = t.end ? t.end - t.start : (state === 'running' ? Date.now() - t.start : null);
      var item = {
        id:m.id, chat:c.id, agent:c.agent, title:c.title || c.agent, text:m.text, result:'',
        start:t.start, day:day(t.start), time:m.time, state:state, label:labels[state],
        elapsed:elapsed, duration:elapsed === null ? '时长未知' : duration(elapsed), unread:!!t.unread
      };
      byId[m.id] = item;
      out.push(item);
    });
  });
  return out.sort(function (a,b) { return b.start - a.start; });
}
function summary(items) {
  var s = {total:items.length, running:0, done:0, failed:0, unknown:0, unread:0};
  var ms = 0;
  items.forEach(function (t) {
    s[t.state]++;
    if (t.unread) s.unread++;
    if (t.state === 'failed' || t.state === 'done') ms += t.elapsed;
  });
  s.duration = duration(ms);
  s.rate = s.total ? Math.round(100 * s.done / s.total) + '%' : '—';
  return s;
}
function excerpt(text) {
  var line = String(text || '').replace(/\s+/g,' ').trim();
  return line.length > 80 ? line.slice(0,80) + '…' : line;
}
function report(items, date) {
  var today = items.filter(function (t) { return t.day === date; });
  var s = summary(today);
  var lines = [date + ' 任务日报', '发起 ' + s.total + ' 项，完成率 ' + s.rate + '，已结束任务累计耗时 ' + s.duration];
  ['failed','unknown','running','done'].forEach(function (state) {
    if (!s[state]) return;
    lines.push('', labels[state] + '（' + s[state] + '）');
    today.forEach(function (t) {
      if (t.state !== state) return;
      lines.push(t.time + ' ' + t.agent + ' · ' + excerpt(t.text));
      if (t.result) lines.push('  ' + excerpt(t.result));
    });
  });
  if (!s.total) lines.push('今天还没有发起任务。');
  return lines.join('\n');
}

module.exports = {
  space:space, migrate:migrate, resetKeys:resetKeys, watch:watch, focus:focus, detach:detach, tabs:tabs, setTabs:setTabs,
  chats:chats, find:find, edit:edit, remove:remove, running:running, begin:begin, saveDraft:saveDraft,
  record:record, markRead:markRead, tasks:tasks, summary:summary, report:report, day:day, uid:uid
};
