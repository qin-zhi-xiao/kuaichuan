var relay = require('../../utils/relay.js');

function merge(a, b) {
  var out = {};
  Object.keys(a).forEach(function (k) { out[k] = a[k]; });
  Object.keys(b).forEach(function (k) { out[k] = b[k]; });
  return out;
}

Page({
  data: {
    agentName: '',
    view: 'list', // list | profile | raw
    list: [],
    groups: [],
    rawItems: [],
    profile: null,
    fields: [],
    profileErr: '',
    loading: true,
    err: '',
    // 编辑态（原始文件全文编辑）
    editing: false,
    editId: '',
    editLabel: '',
    editContent: '',
    editMasked: false,
    editTruncated: false,
    saving: false
  },

  onLoad: function (options) {
    var agent = options && options.agent ? decodeURIComponent(options.agent) : '';
    this.setData({ agentName: agent, view: agent ? 'profile' : 'list' });
    this.load();
  },

  load: function () {
    var self = this;
    this.setData({ loading: true, err: '', editing: false });
    relay.configRequest('configs', {}).then(function (r) {
      if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
      var list = r.list || [];
      var groups = [];
      var index = {};
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        var key = c.agent || '其他';
        if (!index[key]) {
          index[key] = { agent: key, items: [] };
          groups.push(index[key]);
        }
        index[key].items.push(c);
      }
      self.setData({
        list: list,
        groups: groups,
        loading: false,
        rawItems: self.data.agentName ? list.filter(function (x) { return x.agent === self.data.agentName; }) : []
      });
      if (self.data.agentName) self.loadProfile();
    }).catch(function (e) {
      self.setData({ loading: false, err: '连不上电脑：' + (e && e.message ? e.message : e) });
    });
  },

  // 点分组卡片 / 齿轮入口 → 进入这一家的专属设置页
  goAgent: function (e) {
    var name = e.currentTarget.dataset.agent || '';
    this.setData({
      agentName: name,
      view: 'profile',
      profile: null,
      fields: [],
      profileErr: '',
      editing: false,
      rawItems: this.data.list.filter(function (x) { return x.agent === name; })
    });
    this.loadProfile();
  },

  showAll: function () {
    this.setData({ agentName: '', view: 'list', profile: null, fields: [], profileErr: '', editing: false });
  },

  // 拉字段清单，再逐项读当前值；没有 profile 的智能体降级为原始配置列表
  loadProfile: function () {
    var self = this;
    var name = this.data.agentName;
    if (!name) return;
    this.setData({ profileErr: '' });
    relay.configRequest('agent_profiles', {}).then(function (r) {
      if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
      var all = r.profiles || [];
      var p = null;
      for (var i = 0; i < all.length; i++) {
        if (all[i].id === name) { p = all[i]; break; }
      }
      if (!p) {
        self.setData({ view: 'raw', profile: null, fields: [] });
        return;
      }
      var items = (p.fields || []).map(function (f) {
        return {
          key: f.key, label: f.label, kind: f.kind, path: f.path,
          options: f.options || [], hint: f.hint || '',
          value: '', exists: false, optionIndex: 0, changed: false
        };
      });
      self.setData({ view: 'profile', profile: p, fields: items });
      return Promise.all(items.map(function (f) {
        return relay.configRequest('profile_read', { configId: p.configId, field: f.key })
          .then(function (rr) {
            return (rr && rr.ok) ? { value: rr.value || '', exists: !!rr.exists } : { value: '', exists: false };
          }).catch(function () { return { value: '', exists: false }; });
      })).then(function (vals) {
        var next = self.data.fields.map(function (f, idx) {
          var v = vals[idx] || { value: '', exists: false };
          var oi = (f.options || []).indexOf(v.value);
          return merge(f, {
            value: v.value, exists: v.exists,
            optionIndex: oi >= 0 ? oi : 0, changed: false
          });
        });
        self.setData({ fields: next });
      });
    }).catch(function (e) {
      self.setData({ profileErr: '读取专属设置失败：' + (e && e.message ? e.message : e) });
    });
  },

  patchField: function (idx, patch) {
    var fields = this.data.fields.slice();
    if (!fields[idx]) return;
    fields[idx] = merge(merge(fields[idx], patch), { changed: true });
    this.setData({ fields: fields });
  },

  onFieldPicker: function (e) {
    var idx = Number(e.currentTarget.dataset.i);
    var f = this.data.fields[idx];
    if (!f) return;
    var val = (f.options || [])[Number(e.detail.value)] || '';
    this.patchField(idx, { value: val, optionIndex: Number(e.detail.value) });
  },

  onFieldInput: function (e) {
    var idx = Number(e.currentTarget.dataset.i);
    this.patchField(idx, { value: e.detail.value });
  },

  onFieldSwitch: function (e) {
    var idx = Number(e.currentTarget.dataset.i);
    this.patchField(idx, { value: e.detail.value ? 'true' : 'false' });
  },

  // 串行写：每次 profile_write 都是「读原文件 → 改一键 → 写回」，并发会互相覆盖
  saveProfile: function () {
    var self = this;
    var p = this.data.profile;
    if (!p || this.data.saving) return;
    var changes = this.data.fields.filter(function (f) { return f.changed; });
    if (!changes.length) {
      wx.showToast({ title: '没有改动', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '保存到电脑？',
      content: '只改你调整过的字段，写前会自动备份原文件，密钥与其他配置不动。',
      confirmText: '保存',
      success: function (res) {
        if (!res.confirm) return;
        self.setData({ saving: true });
        var chain = Promise.resolve();
        for (var i = 0; i < changes.length; i++) {
          (function (f) {
            chain = chain.then(function () {
              return relay.configRequest('profile_write', { configId: p.configId, field: f.key, value: f.value });
            }).then(function (r) {
              if (!r || !r.ok) throw new Error((r && r.error) || '写入失败');
            });
          })(changes[i]);
        }
        chain.then(function () {
          self.setData({ saving: false });
          wx.showToast({ title: '已保存', icon: 'success' });
          self.loadProfile();
        }).catch(function (e) {
          self.setData({ saving: false });
          wx.showToast({ title: '保存失败：' + (e && e.message ? e.message : e), icon: 'none' });
        });
      }
    });
  },

  // 高级：直达这一家的原始配置文件全文编辑
  openRawConfig: function () {
    var id = this.data.profile && this.data.profile.configId;
    if (id) this.openItemById(id);
  },

  openItem: function (e) {
    this.openItemById(e.currentTarget.dataset.id);
  },

  openItemById: function (id) {
    var self = this;
    var c = null;
    for (var i = 0; i < this.data.list.length; i++) {
      if (this.data.list[i].id === id) { c = this.data.list[i]; break; }
    }
    wx.showLoading({ title: '读取中…' });
    relay.configRequest('config_read', { id: id }).then(function (r) {
      wx.hideLoading();
      if (!r || !r.ok) {
        wx.showToast({ title: (r && r.error) || '读取失败', icon: 'none' });
        return;
      }
      self.setData({
        editing: true,
        editId: id,
        editLabel: c ? (c.agent + ' · ' + c.label) : id,
        editContent: r.content || '',
        editMasked: !!r.masked,
        editTruncated: !!r.truncated
      });
    }).catch(function () {
      wx.hideLoading();
      wx.showToast({ title: '读取失败', icon: 'none' });
    });
  },

  onEdit: function (e) {
    this.setData({ editContent: e.detail.value });
  },

  cancelEdit: function () {
    this.setData({ editing: false, editId: '', editContent: '' });
  },

  saveEdit: function () {
    var self = this;
    if (this.data.saving) return;
    if (this.data.editTruncated) {
      wx.showToast({ title: '内容已截断，请在电脑端编辑', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '保存到电脑？',
      content: '会先备份一份原文件。带「•••」的密钥值会自动保留，不会被覆盖。',
      confirmText: '保存',
      success: function (res) {
        if (!res.confirm) return;
        self.setData({ saving: true });
        relay.configRequest('config_write', {
          id: self.data.editId,
          content: self.data.editContent
        }).then(function (r) {
          self.setData({ saving: false });
          if (r && r.ok) {
            wx.showToast({ title: '已保存', icon: 'success' });
            self.setData({ editing: false });
            self.load();
          } else {
            wx.showToast({ title: (r && r.error) || '写入失败', icon: 'none' });
          }
        }).catch(function (e) {
          self.setData({ saving: false });
          wx.showToast({ title: '写入失败：' + (e && e.message ? e.message : e), icon: 'none' });
        });
      }
    });
  },

  copyContent: function () {
    wx.setClipboardData({ data: this.data.editContent });
  }
});
