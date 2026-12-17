// 「电脑端」说明页：告诉第一次打开小程序的人，电脑上那个程序是什么、从哪拿、怎么跑。
// 面向评审：不跳外链（小程序访问不了未备案域名），只给可复制的地址文本。
Page({
  data: {
    ver: '1.5.0',
    repo: 'github.com/qin-zhi-xiao/kuaichuan',
    dl: 'github.com/qin-zhi-xiao/kuaichuan/blob/main/releases/kuaichuan-v1.5.0-win64.zip',
    exeLine: 'kuaichuan.exe  /  476 KB  /  Windows 10 · 11'
  },

  back: function () {
    wx.navigateBack({ delta: 1 });
  },

  copyRepo: function () {
    var self = this;
    wx.setClipboardData({
      data: 'https://' + self.data.repo,
      success: function () {
        wx.showToast({ title: '地址已复制', icon: 'success' });
      }
    });
  },

  copyDl: function () {
    var self = this;
    wx.setClipboardData({
      data: 'https://' + self.data.dl,
      success: function () {
        wx.showToast({ title: '下载地址已复制', icon: 'success' });
      }
    });
  }
});
