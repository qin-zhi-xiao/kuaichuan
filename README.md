# 快传

手机接管电脑终端与智能体（微信小程序竞赛项目）。

> 🔑 **电脑端不再需要任何云开发密钥。** 第一次启动时 exe 用配对码向中继登记一台设备，
> 云端只回一个**只属于这台电脑**的设备令牌（存在 `dist\.device-token`），之后所有请求都带它。
> 云开发的管理员 Key 只留在服务端环境变量 `KC_API_KEY` 里，绝不下发到客户端。
> 旧版的 `.cloudbase-apikey` 仍可作为兼容手段传入，但**分发时不要再带**。

## 快速开始

**下载下来就能跑，不需要编译，也不需要密钥。**

1. 拿到代码：`git clone …` 或 GitHub 页面上 **Code → Download ZIP** 后解压
   （ZIP 里没有 `.git`，但 `releases\kuaichuan.exe` 是随包提供的成品）
2. 双击 **`dist\launch.cmd`**
   - 第一次运行会把 `releases\kuaichuan.exe` 复制到 `dist\`，然后拉起进程并自动打开控制台
   - 启动即为**云端中转模式**（`mode=gw`），控制台页面上会显示 6 位配对码与动态确认码
3. 手机微信小程序 → 配置连接（未绑定时先去「账号」页把控制台的**绑定确认码**填进去）
   - 绑定成功后设备显示「在线」，之后用配对码即可
   - 手机与电脑在同一 WiFi 时也可以直接走局域网：地址 `电脑内网IP:8765`，令牌就是配对码
   - 换电脑/换网络时，用手机浏览器先开 `http://电脑IP:8765/ping?t=配对码` 自检

> 局域网模式下手机连不上、电脑上能看到端口在听 → 多半是 Windows 防火墙拦了入站：
> 用**管理员**运行一次 `dist\open-firewall.cmd`（放行 `kuaichuan.exe` 与 TCP 8765）。

## 目录

| 目录 | 内容 |
|---|---|
| `src/` | 小程序源码（7 个页面） |
| `pc/` | 电脑端 Rust 源码（纯标准库 + Win32 FFI） |
| `cloud/` | 两个云函数；**部署说明见 `cloud/README.md`** |
| `dist/` | 本机运行用的 exe 与启动脚本 |
| `releases/` | 分发的 exe 与 zip（只放行正式分发文件） |
| `docs/` | **项目报告、需求方案、开发记录** |
| `tools/` | 推送、CDP 自动化脚本 |

## 从哪读起

- 接手这个项目、想快速看懂上下文 → `CODEBUDDY.md`
- 想知道这个项目做了什么、做到什么程度 → `docs/项目报告.md`
- 想知道最初的需求和设计 → `docs/快传-需求与方案-v0.1.md`
- 想知道云开发怎么打通的、踩了哪些坑 → `docs/B方案-云开发中转打通记录.md`
- 想部署云函数、配置密钥与鉴权 → `cloud/README.md`
- 想知道版本迭代细节 → `docs/开发记录-v0.2.md`

---

## 📥 下载

**推荐：完整分发包**（解压即用，无需任何配置）

- [kuaichuan-v1.6.0-rc.11-win64.zip](https://raw.githubusercontent.com/qin-zhi-xiao/sanxian-remote-control/main/releases/kuaichuan-v1.6.0-rc.11-win64.zip)（当前版本）
- [kuaichuan-v1.5.0-win64.zip](https://raw.githubusercontent.com/qin-zhi-xiao/sanxian-remote-control/main/releases/kuaichuan-v1.5.0-win64.zip)（上一正式版）

解压后双击 `启动快传.cmd`，三步上手：

1. 程序窗口显示 6 位配对码（首次随机生成，自动记住）
2. 手机打开「快传」小程序，输入配对码即可连接
3. 桌面快捷方式自动创建；关窗口即退出

> 包内含 `kuaichuan.exe`（约 440 KB）+ 启动脚本。网关地址已内置，双击 exe 也能直接跑。
> 网关模式会同时开一个本地网页控制台（自动在浏览器打开），电脑上也能看状态。
>
> 单文件 [kuaichuan.exe](https://raw.githubusercontent.com/qin-zhi-xiao/sanxian-remote-control/main/releases/kuaichuan-v1.6.0-rc.11.exe)
> 也可用（网关地址已内置），**不需要任何密钥文件**。

### 安全说明

电脑端**不携带**云开发管理员凭据。首次启动时它用配对码向中继登记设备，云端返回一个
只对这台电脑有效的设备令牌（`dist\.device-token`，30 天有效）；中继据此只允许它操作自己的设备。
云开发的管理员 Key 只存在于服务端环境变量 `KC_API_KEY`，客户端拿不到。
电脑端的操作另外受 **配对码 + 账号设备绑定验证** 保护，拿到令牌也不等于能操作别人的电脑。

### 首次使用

1. 电脑上双击 `dist\launch.cmd`（等价于 `kuaichuan.exe --gw <网关地址> --code 886613`）
2. 微信打开小程序，先在小程序里按控制台显示的**绑定确认码**完成账号绑定
3. 绑定后设备显示「在线」，点「测试连接」通过即可进终端或和智能体对话

---

## 版本

| | |
|---|---|
| 上一正式版 | **v1.5.0**（2026-11-17）— [Release Notes](https://github.com/qin-zhi-xiao/sanxian-remote-control/releases/tag/v1.5.0) |
| 当前工作区 | **v1.6.0-rc.11**（2026-12-26，候选版）：ConPTY Ctrl+C 中断、多会话/SSE、托管版中继与原生中继双模式 |

> 版本号已在 `pc/Cargo.toml`（`VERSION` 取自此处）、两个云函数 `package.json` 与 `package-lock.json` 之间统一为 **1.6.0-rc.11**。
> 改源码版本号后记得重新 `cargo build --release` 并更新 `releases/` 产物与 zip 包；
> `releases/kuaichuan.exe` 与 `releases/kuaichuan-v1.6.0-rc.11.exe` 为同一构建（534,016 字节）。
