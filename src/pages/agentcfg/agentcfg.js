var relay = require('../../utils/relay.js');

Page({
  data: {
    list: [],
    loading: true,
    err: '',
    // 编辑态
    editing: false,
    editId: '',
    editLabel: '',
    editContent: '',
    editMasked: false,
    editTruncated: false,
    saving: false
  },

  onLoad: function () {
    this.load();
  },

  load: function () {
    var self = this;
    this.setData({ loading: true, err: '' });
    relay.configRequest('configs', {}).then(function (r) {
      if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
      self.setData({ list: (r && r.list) || [], loading: false });
    }).catch(function (e) {
      self.setData({ loading: false, err: '连不上电脑：' + (e && e.message ? e.message : e) });
    });
  },

  openItem: function (e) {
    var self = this;
    var id = e.currentTarget.dataset.id;
    var label = e.currentTarget.dataset.label;
    var agent = e.currentTarget.dataset.agent;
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
        editLabel: agent + ' · ' + label,
        editContent: r.content || '',
        editMasked: !!r.masked,
        editTruncated: !!r.truncated
      });
    }).catch(function (e) {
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
