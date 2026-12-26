# 快传（kuaichuan）— 项目上下文交接

> 2026-11-15 从 DeepSeek Harness 会话迁移到 WorkBuddy 时建立，2026-11-16 安全整修后校对。
> 给接手这个仓库的 AI 助手看：先读完这一页，再动代码。

## 一句话

用微信小程序远程接管电脑终端与本地 AI 智能体（微信小程序竞赛项目，提交站 edu.weixin.qq.com）。
手机打字 → 云函数 → 电脑上的 `kuaichuan.exe` → ConPTY 假终端 / claude・codex 等 CLI。

## 链路

```
微信小程序 src/           云函数 cloud/                 电脑端 pc/
pages/index（配置/欢迎） ─┐
pages/login / account   ─┤
pages/shell / terminal  ─┼→ kuaichuan-fn（小程序侧直连库，带登录会话）
pages/agent / agentcfg  ─┘        │
                                  └→ kuaichuan-relay（HTTP 网关）→ kuaichuan.exe → shell / agent CLI
```

- 小程序用教育版云开发环境 `eval-lifecycle-d7gf433u22f6c2405`，直接读写 `commands` / `devices` 集合。
- 电脑端拿不到那张表（平台租户库无对外 API），所以多了 `kuaichuan-relay` 这个 HTTP 云函数中继：
  `poll` 拉 pending 命令、`update` 回写 stdout/exitCode、`heartbeat` 每 12 秒报活、`ping` 自检。
  详见 `cloud/README.md`。
- **2026-11-16 起**：relay 所有 POST 都要 `Authorization: Bearer <KC_API_KEY>`，
  另有免鉴权的 `GET /health` 供平台探活；网关层 `EnableAuth=false`，鉴权全靠函数层。

## 目录

| 路径 | 内容 |
|---|---|
| `src/` | 小程序源码：`pages/` **7 个页面**（index / login / shell / terminal / agent / account / agentcfg）；`utils/net.js` 接口层、`utils/relay.js` 中继调用、`utils/user.js` 用户态、`utils/tmpl.js` 模板 |
| `pc/src/main.rs` | 电脑端主逻辑，Rust **纯标准库**（`pc/Cargo.toml` 的 `[dependencies]` 是空的，Win32/ConPTY 直接 FFI）；`pc/src/` 下另有 `terminal_sessions.rs`、`agent_profiles.rs` 等子模块，均须在 `main.rs` 里 `mod` 接入 |
| `pc/src/agent_profiles.rs` | 各家 CLI Agent 专属设置页的字段定义与行级精确读写（JSON/JSONC/TOML/YAML），单一事实来源 |
| `cloud/kuaichuan-fn/` | 小程序侧云函数（登录、会话、设备、命令） |
| `cloud/kuaichuan-relay/` | HTTP 网关中继云函数（重点） |
| `cloud/README.md` | **云函数部署、环境变量、鉴权、接口一览** |
| `dist/` | 本机运行用 exe（560,128 字节，v1.6.0-rc.11）、`启动快传.bat`（局域网模式）；`dist/candidate-1.6.0-rc.11/` 为候选打包产物（不入库） |
| `releases/` | 分发 exe / zip / 启动脚本（只放行正式分发文件，密钥与日志一律忽略） |
| `docs/` | 项目报告 / 需求方案 / 云开发打通记录 / 开发记录 |
| `tools/` | CDP 自动化脚本（`push.js` 上传体验版、`rel-*.js` 发 release），大量截图 |

## 电脑端命令行（见 `pc/src/main.rs` 的参数解析处）

```
kuaichuan.exe --port <端口>      # 默认 8765
              --token <令牌>     # 优先级：--token > 配对码 --code > 随机
              --code <配对码>    # 默认 886613
              --gw <url>         # 云函数网关模式（推荐）
              --cloud            # 云开发直连模式（只能看到默认库，一般别用）
              --lan              # 监听 0.0.0.0，手机/局域网才能连
```

`--gw` 与 `--lan` 可同时给：v1.4.0 起会自动在局域网与云端之间分流。
密钥从 exe 同目录的 `.cloudbase-apikey` 读取（也可用 `--apikey` 传入）。

## 构建 / 运行

```powershell
# 电脑端（无外部依赖，直接编译）
cd pc; cargo build --release        # 产物 pc/target/release/kuaichuan.exe
# 小程序：微信开发者工具导入 C:\...\快传\src（不是仓库根目录）
# 云函数：CloudBase 控制台或 MCP 连接器部署，务必先配环境变量（见 cloud/README.md）
```

## 🔐 凭据与安全（2026-11-16 整修，最重要）

1. **绝不能提交的内联凭据**：`dist/.cloudbase-apikey`、`pc/.cloudbase-apikey`、
   `releases/.cloudbase-apikey`、`tools/key.json`，以及任何 API Key / 会话密钥。
   这些都被 `.gitignore` 挡住；也不要贴进聊天、日志或 issue。
2. 两个云函数**不再内联任何密钥**，统一读环境变量：
   `kuaichuan-relay` → `KC_API_KEY`；`kuaichuan-fn` → `KC_API_KEY` + `KC_SESS_SECRET`。
   缺失时快速失败（relay 返回 503、fn 登录类操作报「未配置」），不降级成弱密钥。
3. **旧的长期管理员 API Key 已吊销并换成新 Key**（2026-11-16）。
   旧串仍留在公开仓库的 git 历史里但已失效；清理历史需要 force push，**未经明确授权不要做**。
4. 轮换 Key 后必须同步所有客户端的 `.cloudbase-apikey` 并**重启进程**（内存里是旧值），
   否则云端返回 `401 unauthorized` / `ACCESS_TOKEN_INVALID`。
5. `.gitignore` 的 `releases/*` 是**白名单**：只放行 `*.zip`、`*.cmd`、`kuaichuan.exe`、
   `kuaichuan-v*.exe`。不要改回 `!releases/*`——它会把密钥、`gw.log`、`.kc-*` 一起放行。
6. `.workbuddy/`（AI 工作记忆）与 `*.bak` 保留在本机，不进公开仓库。

## 硬约束（踩过的坑，别重犯）

1. 两张同名 `commands` 表（小程序库 vs 环境默认库）是两个命名空间，这是必须走云函数中继的根因。
2. 云函数运行时没有 `wx-server-sdk` 的推送能力，所以是 600ms 轮询（延迟 1~2 秒）；别指望改几行就变实时。
3. 已知缺陷：`Ctrl+C` 透传无效、终端无颜色、无 canvas 渲染（120×40 字符网格）。
4. `tools/*.js` 全部依赖一个开着调试端口的 Chrome（CDP），路径/端口写死在脚本里；跑之前先确认浏览器状态。
5. `cargo check --release` 有约 48 个 warning，其中 `main.rs` 的一处 `unreachable pattern` 值得查，
   以及 `SESSION_CWD` / `get_cwd` / `term_run_legacy` / `AGENT_GEN` 等 dead_code（写了没接上线）；
   其余是 FFI 字段命名风格，无害。

## 当前状态（git）

- 远端 `github.com/qin-zhi-xiao/sanxian-remote-control`（**公开仓库**）。
- **2026-11-17 已重写全部历史**（`git filter-branch`，5 个提交 hash 全换）：
  v1.3.0 起随源码入库的旧 API Key 已替换为 `REMOVED-ROTATED-20261116` 占位符，
  并已 force push 到远端。重写前的完整历史备份在 `工作区/快传-backup-20261117.bundle`。
  GitHub 可能短暂缓存旧 SHA 直链，彻底清除需联系 GitHub Support 跑 GC。
- **2026-12-26 起工作区版本号统一为 1.6.0-rc.11**；`tag v1.5.0` 是上一正式发布（历史）。
- HEAD 用 `git log -1` 看，别信文档里写死的 hash。

## 版本号（2026-12-26 已统一为 1.6.0-rc.11）

`pc/Cargo.toml`（`pc/src/main.rs` 的 `VERSION` 用 `env!("CARGO_PKG_VERSION)` 取它）、
`cloud/kuaichuan-fn/package.json`、`cloud/kuaichuan-relay/package.json` 与 `package-lock.json`
全部为 **1.6.0-rc.11**；README 与 `releases/` 产物同步。

> 改源码版本号后必须重新 `cargo build --release` 并更新 `releases/` 产物与 zip 包，
> 否则又会出现「源码版本号、exe 报旧版」的不一致。

## v1.6.0-rc.11 增量（2026-12-26 收尾）

- 电脑端 Rust 拆出 `terminal_sessions.rs` / `native_console.rs` / `console_lifetime.rs` 等模块，多会话 + SSE 增量帧。
- **Ctrl+C 中断**：ConPTY 不支持原生 Ctrl+C（`AttachConsole` 报 ERROR_ACCESS_DENIED、管道里 0x03 无效），
  改为 `terminal_sessions::interrupt_foreground()` 枚举并终止该会话 shell 的子进程树，
  让 shell 回到提示符；对 cmd/powershell 里的外部命令有效，shell 内建 cmdlet 仍无法中断。
  相关两个 Rust 测试已去掉 `#[ignore]`，`cargo test --release` 24 项通过。
- 中继同时支持直连 PG 与云托管 RPC（`cloud/kuaichuan-relay/bindings.js` + `bindings.sql`），
  部署细节见 `cloud/README.md`。
- `tools/test-*.cjs` 为 Node 端验收脚本（`node --test tools/test-*.cjs`），其中
  `tools/test-profiles.cjs` 用隔离的临时 `USERPROFILE` 验收 per-agent 专属设置接口，不碰真实配置。
- **per-agent 专属设置页**：`agent.wxml` 选择弹层与各会话顶栏的齿轮带 `?agent=<名称>` 进 `agentcfg`；
  电脑端 `GET /agent_profiles` 返回字段清单，`POST /profile_read|/profile_write` 只改白名单字段，
  由 `agent_profiles::field_set_file` 按格式精确定位/安全追加，写前备份，绝不注入权限标志（模式由用户自选）；
  `configProtocol` 仍为 1，`config_rpc` 复用同一条配置通道。新增一家 = 注册表加 1 条 + `AGENTS` + `config_allowlist()`。
- `tools/check-versions.cjs` 是版本闸门：以 `pc/Cargo.toml` 为单一事实来源，校验各 `package.json`、
  README/CODEBUDDY 描述、`releases/` 产物名与 md5、exe 内版本串、Rust 模块是否接入 `main.rs`、
  打包脚本默认 Label；`tools/package-candidate.ps1` 打包前会自动调用它（不一致即中止）。

## 下一步（按优先级）

1. canvas 渲染终端，解决无颜色 / 滚动卡顿
2. 轮询 600ms → 300ms，压缩延迟
3. `Ctrl+C` 透传（外部命令已解决，shell 内建长任务仍待办）
4. 局域网直连走 UDP 广播自动发现，省掉手动填 IP
5. 托管版中继上线：`bindings.sql` 建表/RPC、环境变量配置（见 `cloud/README.md`）

## 文档索引

- 接手必读 → 本文件
- 云函数部署 / 鉴权 / 接口 → `cloud/README.md`
- 做了什么、做到哪 → `docs/项目报告.md`
- 最初需求与设计 → `docs/快传-需求与方案-v0.1.md`
- 云开发怎么打通的、坑在哪 → `docs/B方案-云开发中转打通记录.md`
- 版本迭代细节 → `docs/开发记录-v0.2.md`
