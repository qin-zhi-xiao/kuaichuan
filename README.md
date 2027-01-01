# 快传

手机接管电脑终端与智能体（微信小程序竞赛项目）。

> 手机和电脑在同一个 Wi-Fi 下，**局域网直连**，不经过任何云端、不需要登录账号、不需要密钥。

## 快速开始

**下载下来就能跑，不需要编译，也不需要联网账号。**

1. 拿到代码：`git clone …` 或 GitHub 页面上 **Code → Download ZIP** 后解压
   （ZIP 里没有 `.git`，但 `releases\kuaichuan.exe` 是随包提供的成品）
2. 双击 **`dist\launch.cmd`**（或解压分发包后双击 `启动快传.cmd`）
   - 第一次运行会把 `releases\kuaichuan.exe` 复制到 `dist\`，然后拉起进程并打开原生控制台
   - 控制台「设备概览」显示**配对码**与**局域网地址**（如 `192.168.1.10:8765`）
3. 手机打开「快传」小程序 →「添加设备」，填上述地址与配对码，点「连接」即可进入

> 手机连不上、电脑上能看到端口在听 → 多半是 Windows 防火墙拦了入站：
> 用**管理员**运行一次 `dist\open-firewall.cmd`（放行 `kuaichuan.exe` 与 TCP 8765）。

## 目录

| 目录 | 内容 |
|---|---|
| `src/` | 小程序源码（7 个页面，纯局域网直连） |
| `pc/` | 电脑端 Rust 源码（纯标准库 + Win32 FFI） |
| `dist/` | 本机运行用的 exe 与启动脚本 |
| `releases/` | 分发的 exe 与 zip（只放行正式分发文件） |
| `docs/` | **项目报告、需求方案、开发记录** |
| `tools/` | 版本校验、打包、测试与 CDP 自动化脚本 |

## 从哪读起

- 接手这个项目、想快速看懂上下文 → `CODEBUDDY.md`
- 想知道这个项目做了什么、做到什么程度 → `docs/项目报告.md`
- 想知道最初的需求和设计 → `docs/快传-需求与方案-v0.1.md`
- 想知道版本迭代细节 → `docs/开发记录-v0.2.md`

---

## 📥 下载

**推荐：完整分发包**（解压即用，无需任何配置）

- [kuaichuan-v1.6.0-rc.11-win64.zip](https://raw.githubusercontent.com/qin-zhi-xiao/sanxian-remote-control/main/releases/kuaichuan-v1.6.0-rc.11-win64.zip)（当前版本）
- [kuaichuan-v1.5.0-win64.zip](https://raw.githubusercontent.com/qin-zhi-xiao/sanxian-remote-control/main/releases/kuaichuan-v1.5.0-win64.zip)（上一正式版）

解压后双击 `启动快传.cmd`，三步上手：

1. 程序启动后再桌面生成快捷方式并打开控制台，首页显示**配对码**与**局域网地址**
2. 手机和电脑连同一个 Wi-Fi；电脑防火墙提示时允许 `kuaichuan.exe` 访问专用网络
3. 手机打开「快传」小程序，填地址与配对码即可连接；关窗口即退出

> 包内含 `kuaichuan.exe` 与启动脚本，不携带任何密钥文件。
>
> 单文件 [kuaichuan.exe](https://raw.githubusercontent.com/qin-zhi-xiao/sanxian-remote-control/main/releases/kuaichuan-v1.6.0-rc.11.exe)
> 也可用，**不需要任何密钥文件**。

### 安全说明

- 所有请求只发往你填写的局域网地址（`http://电脑IP:8765`），不经过第三方服务器。
- 除 `/ping` 探活外，所有接口都要带 `X-KC-Token`（即控制台显示的配对码）。
- 配对码在首次启动时随机生成并保存在本机；不要发给别人。
- 电脑端命令行还支持 `--port` 与 `--token` 自定义端口和配对码。

### 首次使用

1. 电脑上双击 `dist\launch.cmd`（等价于 `kuaichuan.exe`，默认监听 `0.0.0.0:8765`）
2. 微信打开小程序，在「配置连接」点「添加设备」，填入控制台显示的局域网地址和配对码
3. 连接成功后即可进终端或和智能体对话

---

## 版本

| | |
|---|---|
| 上一正式版 | **v1.5.0**（2026-11-17）— [Release Notes](https://github.com/qin-zhi-xiao/sanxian-remote-control/releases/tag/v1.5.0) |
| 当前工作区 | **v1.6.0-rc.11**（2026-12-26，候选版）：纯局域网直连、ConPTY Ctrl+C 中断、多会话/SSE |

> 版本号以 `pc/Cargo.toml` 为单一事实来源（`VERSION` 取自此处）**1.6.0-rc.11**；小程序构建号在 `src/pages/index/index.js` 的 `build`。
> 改源码版本号后记得重新 `cargo build --release` 并更新 `releases/` 产物与 zip 包；
> `releases/kuaichuan.exe` 与 `releases/kuaichuan-v1.6.0-rc.11.exe` 为同一构建。
