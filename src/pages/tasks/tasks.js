var work = require('../../utils/work.js');

function matches(query, parts) {
  return !query || parts.join(' ').toLowerCase().indexOf(query) >= 0;
}

Page({
  data: {
    sections:['任务','消息','今日日报'], section:0,
    filters:['全部','进行中','已完成','失败','待核实','未读'],
    filter:'全部', favorites:false, query:'', selected:'',
    stats:{}, rows:[], more:false, report:'', date:''
  },
  onLoad:function (options) {
    this._space = work.space();
    this.setData({section:options && options.history ? 1 : 0});
  },
  onShow:function () {
    this._hidden = false;
    if (!this.currentSpace()) return;
    var self = this;
    this._unwatch = work.watch(this._space, function (kind) {
      if (kind === 'chats') self.load();
    });
    this.load();
  },
  onHide:function () {
    this._hidden = true;
    clearInterval(this._timer);
    this._timer = null;
    if (this._unwatch) this._unwatch();
    this._unwatch = null;
  },
  onUnload:function () { this.onHide(); },
  currentSpace:function () {
    if (this._hidden) return false;
    if (this._space && this._space === work.space(true)) return true;
    this.onHide();
    this._rows = [];
    this._chats = [];
    this.setData({rows:[],stats:{},report:'',query:'',selected:'',more:false});
    wx.navigateBack();
    return false;
  },
  load:function () {
    if (!this.currentSpace()) return;
    this._chats = work.chats(this._space);
    var self = this;
    this.render();
    if (!this._timer) this._timer = setInterval(function () {
      if (self.currentSpace() && (self.data.stats.running || self.data.date !== work.day(Date.now()))) self.render();
    }, 5000);
  },
  render:function () {
    var items = work.tasks(this._chats);
    var date = work.day(Date.now());
    var data = this.data;
    var query = data.query.trim().toLowerCase();
    var view = {date:date, stats:work.summary(items), report:'', rows:[], more:false};
    var rows = [];
    if (data.section === 2) {
      view.report = work.report(items, date);
    } else if (data.section === 0) {
      items.forEach(function (t) {
        if (data.filter === '未读' ? !t.unread : data.filter !== '全部' && t.label !== data.filter) return;
        if (!matches(query,[t.text,t.result,t.title,t.agent])) return;
        rows.push({id:t.id, chat:t.chat, title:t.title, status:t.label, state:t.state, unread:t.unread,
          meta:t.day + '  ' + t.time + ' · ' + t.duration, text:t.text, result:t.result});
      });
    } else {
      this._chats.forEach(function (chat) {
        chat.messages.slice().reverse().forEach(function (m) {
          if (!m.text || (data.favorites && !m.starred) || !matches(query,[m.text,chat.title,chat.agent])) return;
          rows.push({id:m.id, chat:chat.id, title:chat.title || chat.agent || '对话',
            meta:(m.role === 'me' ? '我' : chat.agent || '智能体') + ' · ' + m.time + (chat.archived ? ' · 已归档' : ''),
            text:m.text, starred:!!m.starred});
        });
      });
    }
    this._rows = rows;
    var limit = this._limit || 20;
    view.rows = rows.slice(0,limit).map(function (r) {
      var open = data.selected === r.chat + ':' + r.id;
      return {id:r.id, key:r.chat + ':' + r.id, title:r.title, meta:r.meta, state:r.state || '',
        status:r.status || '', unread:!!r.unread, starred:!!r.starred, open:open,
        text:r.text.slice(0,open ? 12000 : 110), result:(r.result || '').slice(0,open ? 12000 : 100),
        clipped:open && (r.text.length > 12000 || (r.result || '').length > 12000)};
    });
    view.more = rows.length > limit;
    this.setData(view);
  },
  change:function (patch) {
    if (!this.currentSpace()) return;
    this._limit = 20;
    patch.selected = '';
    this.setData(patch);
    this.render();
  },
  section:function (e) { this.change({section:Number(e.currentTarget.dataset.index),query:'',filter:'全部'}); },
  filter:function (e) { this.change({filter:e.currentTarget.dataset.filter}); },
  favorites:function () { this.change({favorites:!this.data.favorites}); },
  search:function (e) { this.change({query:e.detail.value}); },
  more:function () {
    if (!this.currentSpace()) return;
    this._limit = (this._limit || 20) + 20;
    this.render();
  },
  rowFor:function (e) {
    if (!this.currentSpace()) return;
    // 新回复可能让列表在按下和松手之间重新排序。不能用旧的行号。
    var key = e.currentTarget.dataset.key;
    for (var i = 0; i < this.data.rows.length; i++) {
      if (this.data.rows[i].key === key) return this._rows[i];
    }
  },
  expand:function (e) {
    var row = this.rowFor(e);
    if (!row) return;
    var key = row.chat + ':' + row.id;
    var selected = this.data.selected === key ? '' : key;
    this.setData({selected:selected});
    if (selected && row.unread && this.data.filter !== '未读') work.markRead(this._space,row.chat,row.id);
    this.render();
  },
  read:function (e) {
    var row = this.rowFor(e);
    if (row) work.markRead(this._space,row.chat,row.id);
  },
  star:function (e) {
    var row = this.rowFor(e);
    if (row) work.edit(this._space,row.chat,function (c) {
      var m = work.find(c.messages,row.id);
      if (m) m.starred = !m.starred;
    });
  },
  copy:function (e) {
    var row = this.rowFor(e);
    if (row) wx.setClipboardData({data:row.result ? row.text + '\n\n' + row.result : row.text});
  },
  copyReport:function () {
    if (!this.currentSpace()) return;
    var self = this;
    var report = this.data.report;
    wx.showModal({title:'复制今日日报？', content:'包含提问和回复摘录。分享前请检查是否有个人信息或敏感内容。',
      confirmText:'复制', success:function (v) {
        if (v.confirm && self.currentSpace() && self.data.section === 2) wx.setClipboardData({data:report});
      }});
  }
});
