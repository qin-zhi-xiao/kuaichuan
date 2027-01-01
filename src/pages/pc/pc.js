// 小程序与电脑端各自发版。打包时 check-versions.cjs 核对电脑端版本与 ZIP。
var ver = '1.6.0-rc.11';
var repo = 'qin-zhi-xiao/kuaichuan';
var filename = 'kuaichuan-v' + ver + '-win64.zip';

function copyAddress(page, address, successMessage) {
  wx.setClipboardData({
    data: address,
    success: function () {
      wx.showToast({ title: successMessage, icon: 'success' });
    },
    fail: function () {
      page.setData({ showAddress: true });
      wx.showToast({ title: '请长按地址复制', icon: 'none' });
    }
  });
}

Page({
  data: {
    ver: ver,
    repo: 'https://github.com/' + repo,
    dl: 'https://raw.githubusercontent.com/' + repo + '/main/releases/' + filename,
    showAddress: false
  },

  back: function () {
    wx.navigateBack({ delta: 1 });
  },

  copyRepo: function () {
    copyAddress(this, this.data.repo, '仓库地址已复制');
  },

  copyDl: function () {
    copyAddress(this, this.data.dl, '下载地址已复制');
  },

  toggleAddress: function () {
    this.setData({ showAddress: !this.data.showAddress });
  }
});
