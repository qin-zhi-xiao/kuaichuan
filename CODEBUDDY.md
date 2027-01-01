# 快传（kuaichuan）— 项目上下文交接

> 2026-11-15 从 DeepSeek Harness 会话迁移到 WorkBuddy 时建立；2027-01-02 移除全部云端链路后重写。
> 给接手这个仓库的 AI 助手看：先读完这一页，再动代码。

## 一句话

用微信小程序远程接管电脑终端与本地 AI 智能体（微信小程序竞赛项目，提交站 edu.weixin.qq.com）。
**纯局域网直连**：手机和电脑在同一 Wi-Fi，小程序直接请求电脑上的 `kuaichuan.exe`（HTTP，默认 8765 端口）。
不经过任何云函数 / 中继 / 云开发，不需要登录、账号、动态确认码、推送。

## 链路

```
微信小程序 src/  ──HTTP(X-KC-Token=配对码)──▶  电脑上的 kuaichuan.exe（0.0.0.0:8765 + [::]:8765）
  pages/index（配置/主界面）                        ├─ ConPTY 多会话终端（/screen /events /input）
  pages/shell（选终端环境）                         ├─ 本地 CLI Agent（/agents /agent /agent/*）
  pages/terminal / pages/agent / tasks / agentcfg   ├─ 配置读写（/configs /agent_profiles …）
  pages/pc（电脑端下载说明）                         └─ 原生 Win32 控制台窗口（显示配对码、地址、状态）
  components/kctabs（窗口标签栏）
```

- 没有云端模式、没有 `--gw/--cloud/--env/--apikey/--code` 参数，`--lan` 仅为兼容保留的空操作。
- 电脑端默认即监听所有网卡（IPv4 `0.0.0.0` + IPv6 `[::]`），配对码来自 `--token` 或首次随机生成并记住。
- 已有进程占用端口时，`kuaichuan.exe` 会通过命名事件 `Local\Kuaichuan.OpenConsole.<port>` 唤起已有控制台窗口。

## 目录

| 路径 | 内容 |
|---|---|
| `src/` | 小程序源码：`pages/` **7 个页面**（index / shell / terminal / agent / tasks / agentcfg / pc）；`utils/net.js` 局域网请求与地址解析、`utils/relay.js` 数据层（配置/终端/智能体/本地历史，名字是历史遗留）、`utils/link.js` 统一在线判定、`utils/work.js` 本地任务与对话空间、`utils/ptyview.js`、`utils/tmpl.js` |
| `pc/src/main.rs` | 电脑端主逻辑，Rust **纯标准库**（`pc/Cargo.toml` 的 `[dependencies]` 是空的，Win32/ConPTY 直接 FFI）；子模块须在 `main.rs` 里 `mod` 接入 |
| `pc/src/terminal_sessions.rs` | 多会话终端、SSE 增量帧、`interrupt_foreground()` 中断 |
| `pc/src/native_console.rs` + `native_console/dashboard.rs` | 原生 Win32 控制台（左侧栏 + 概览/智能体/日志），480×200 DLU owner-draw |
| `pc/src/console_lifetime.rs` / `console_reopen.rs` | 控制台生命周期（关窗口 4 秒后退出）与唤起已有窗口 |
| `pc/src/agent_profiles.rs` | 各家 CLI Agent 专属设置页字段定义与行级精确读写（JSON/JSONC/TOML/YAML） |
| `dist/` | 本机运行用 exe、`launch.cmd`、`启动快传.bat`、`open-firewall.cmd` |
| `releases/` | 分发 exe / zip / 启动脚本（只放行正式分发文件） |
| `docs/` | 项目报告 / 需求方案 / 开发记录（其中云端时期的文档仅作历史留存） |
| `tools/` | 版本校验（`check-versions.cjs`）、清单（`check-manifest.js`）、打包（`package-candidate.ps1` / `package-edu.ps1`）、测试（`test-miniapp.cjs`、`test-desktop.cjs`、`test-profiles.cjs`）、CDP 自动化脚本 |

## 电脑端命令行（`pc/src/main.rs` 参数解析处）

```
kuaichuan.exe --port <端口>    # 默认 8765，始终监听 0.0.0.0 与 [::]
              --token <配对码> # 为空时随机生成（gen_token）
              --unsafe         # 关闭某些安全限制（调试用）
              --lan            # 兼容旧脚本的空操作
```

## 构建 / 运行

```powershell
# 电脑端（无外部依赖，直接编译）
cd pc; cargo build --release        # 产物 pc/target/release/kuaichuan.exe
# 小程序：微信开发者工具导入 C:\...\快传\src（不是仓库根目录）
# 本地运行：双击 dist\launch.cmd，或直接运行 dist\kuaichuan.exe
```

## 局域网 HTTP 接口

- `GET /ping` 公开探活；其余都要 `X-KC-Token: <配对码>`（或 `?t=`），错误返回 401/403。
- 常用路由：`/info`、`/status`、`/screen`、`/events`(SSE)、`/input`、`/session_restart`、`/session_close`、`/shell`、`/sessions`、`/agents`、`/agent`、`/agent/*`、`/exec`、`/configs`、`/config_read|write`、`/agent_profiles`、`/profile_read|write`、`/file_read`、`/log`、`/raw`、`/tools`。
- `/status` 返回 `{"ok":true,"version":..,"code":..,"mode":"lan","modeLabel":"局域网直连","port":..,"uptimeMs":..,"agents":..,"lanLastSec":..}`（`gateway` 字段留空仅作兼容）。

## 🔐 凭据与安全

1. 配对码就是访问令牌，保存在小程序本地存储 `kc_device_code` / `kc_lan_token` 与电脑端 exe 同目录的配置里。
2. 绝不要把 `.cloudbase-apikey`、`tools/key.json` 等旧密钥或任何 API Key 提交进仓库、贴进聊天或日志。
3. `.gitignore` 的 `releases/*` 是**白名单**：只放行 `*.zip`、`*.cmd`、`kuaichuan.exe`、`kuaichuan-v*.exe`。
4. `.workbuddy/`（AI 工作记忆）与 `*.bak` 保留在本机，不进公开仓库。
5. 历史：云函数时代的内联密钥已于 2026-11-17 重写历史并轮换；旧云函数与脚本已于 2027-01-02 整体删除。

## 硬约束（踩过的坑，别重犯）

1. 小程序只走局域网：没有 `wx.cloud`、没有云函数、没有 `kc_cloud_token`/`kc_user` 登录态（`work.js` 仍兼容读取 `kc_user.uid` 以隔离旧记录）。
2. 旧「跑完叫我」(🔔 / 订阅消息 / webhook 推送) 已整个移除，别再引入。
3. 已知缺陷：`Ctrl+C` 透传对 shell 内建长任务无效（外部命令由 `terminal_sessions::interrupt_foreground()` 终止子进程树解决）；终端仍为 120×40 字符网格，未做 canvas 渲染。
4. `tools/*.js` 里大量 CDP 脚本依赖开着调试端口的 Chrome/Edge，路径/端口写死在脚本里。
5. 新增一家 Agent = `agent_profiles.rs` 注册表加 1 条 + 小程序 `AGENTS` + `config_allowlist()`。
6. 改版本号：`pc/Cargo.toml`、`README.md`、`releases/` 产物与 zip；小程序构建号在 `src/pages/index/index.js` 的 `build`。

## 当前状态（git）

- 远端 `github.com/qin-zhi-xiao/sanxian-remote-control`（**公开仓库**）。
- **2026-11-17 已重写全部历史**（`git filter-branch`）；重写前的完整历史备份在 `工作区/快传-backup-20261117.bundle`。
- **2027-01-02 移除云端**：删除 `cloud/`、登录/账号页与 `utils/user.js`、云函数测试与云端自动化脚本。
- HEAD 用 `git log -1` 看，别信文档里写死的 hash。

## 版本号（已统一为 1.6.0-rc.11）

`pc/Cargo.toml`（`pc/src/main.rs` 的 `VERSION` 用 `env!("CARGO_PKG_VERSION")` 取它）为 **1.6.0-rc.11**；
小程序构建号 `src/pages/index/index.js` 的 `build` 为 **1.19.0**。
`node tools/check-versions.cjs` 是版本闸门：校验 README/CODEBUDDY、`releases/` 产物名与 md5、exe 内版本串、
Rust 模块是否接入 `main.rs`、打包脚本默认 Label、小程序下载页版本与原生启动脚本。
`tools/package-candidate.ps1` 打包前会自动调用它（不一致即中止）。

## 测试

- `node --test tools/test-miniapp.cjs`：小程序纯逻辑测试（vm 加载页面，mock `wx`/`net`/`link`/`relay`）。
- `node --test tools/test-profiles.cjs`：电脑端 per-agent 设置接口（临时 `USERPROFILE`，不碰真实配置）。
- `node tools/test-desktop.cjs [exe路径]`：起一个本地 exe 走回环 HTTP 验证终端多会话/颜色/输入。
- `node tools/check-manifest.js`：`tools/manifest.json` 与 `src/` 实际文件一致性。
- `cargo test --release`（在 `pc/` 下）：Rust 单元/集成测试。

## 下一步（按优先级）

1. canvas 渲染终端，解决无颜色 / 滚动卡顿
2. 地址自动发现（UDP 广播），省掉手动填局域网 IP
3. shell 内建长任务的 Ctrl+C 中断
4. 继续压缩 SSE 渲染与首屏延迟

## 文档索引

- 接手必读 → 本文件
- 做了什么、做到哪 → `docs/项目报告.md`
- 最初需求与设计 → `docs/快传-需求与方案-v0.1.md`
- 版本迭代细节 → `docs/开发记录-v0.2.md`
