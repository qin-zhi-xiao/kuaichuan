# 快传 · 云函数中继 部署说明

这是整条链上最后一块拼图：让**电脑端 exe** 能读写「小程序那张表」。

## 为什么需要它

实测结论（2026-10-30）：

| 谁 | 访问的 `commands` |
|---|---|
| 小程序 `wx.cloud.database()` | 平台分配给项目的表，能读写，但 API Key 看不到 |
| HTTP API（API Key） | 环境默认库里的同名列，里面有数据，但小程序看不到 |

两张同名表，两个命名空间。`instances/tnt-f0yuqma3g` 直接调还报「数据库连接器未找到」，
说明平台租户库没有对外的 API 入口。云函数跑在平台内部，天然能访问那张表——所以用它当中继。

## 部署前必配（环境变量）

| 云函数 | 变量 | 说明 |
|---|---|---|
| `kuaichuan-relay` | `KC_API_KEY` | 云开发 API Key。**必填**：既是数据库访问凭据，也是网关鉴权凭据 |
| `kuaichuan-relay` | `KC_DEV_SECRET` | 设备令牌签名密钥。**必填**：电脑端用「配对码 + 本机口令」换令牌时签发，`device_auth` 依赖它 |
| `kuaichuan-relay` | `KC_SESS_SECRET` | 手机端「配对码认领」会话令牌签名密钥。**必填**，且必须与 `kuaichuan-fn` 用的是同一串（`claim` 签发的 token 要能被 `kuaichuan-fn` 校验） |
| `kuaichuan-fn` | `KC_API_KEY` | 同上 |
| `kuaichuan-fn` | `KC_SESS_SECRET` | 登录会话签名密钥，用随机长串生成；需与 relay 保持一致 |

> ⚠️ **不要设置弱密钥回退**（如 `'kc-dev'`）：缺 `KC_DEV_SECRET` 时 `device_auth` 会直接拒绝，
> 缺 `KC_SESS_SECRET` 时 `claim` 直接拒绝。两者都不降级成硬编码值——否则任何人都能伪造令牌接管设备。

> ⚠️ 密钥**不要写回源码**。旧 Key 曾随源码进入公开仓库历史，
> 已于 **2026-11-16 轮换并吊销**；线上两个函数当前均已配好上述变量（见文末整修记录）。
> 本地 `dist/` `pc/` `releases/` 三处 `.cloudbase-apikey` 已同步为新 Key。

## 线上实际形态（2026-12-05 核实，以此为准）

relay **不是**云函数，而是跑在**腾讯云云托管（CloudBase Run）** 的容器服务：

| 项 | 值 |
|---|---|
| 环境 | `functional-smelt-d7ez3dy225874ca`（上海，标准版，账号 UIN `100054491832` / APPID `1544826374`） |
| 服务 | `relay`（容器服务，端口 80，1 核 2G，最小实例 0、最大 5，公网访问已开） |
| 默认域名 | `https://relay-356645-10-1544826374.sh.run.tcloudbase.com` |
| 存储（旧版线上） | `KC_STORE=mem` —— 进程内存，容器重启后设备记录归零（需手机重新认领） |
| 存储（v1.6.0-rc.11 候选） | `index.js` 默认 `postgres`（有 `KC_DATABASE_URL` 就直连 PG）；`Dockerfile` 注入 `KC_STORE=cloudbase` 走云托管 RPC。设备归属落 `kc_private.bindings` 表，重启不丢 |

> 📌 控制台「云托管 → 服务管理」列表页有时会渲染成空白快速入门页，**别被它误导**。
> 用 CLI 查最可靠：`tcb cloudrun list -e functional-smelt-d7ez3dy225874ca`。

用 CLI 部署（源码 + 环境变量一次到位）：

```bash
tcb cloudrun deploy -e functional-smelt-d7ez3dy225874ca --service-name relay \
  --source ./cloud/kuaichuan-relay --port 80 --min-num 0 --max-num 5 \
  --open-access-types OA,PUBLIC,MINIAPP \
  --env-params '{"KC_DEV_SECRET":"<64位随机>","KC_SESS_SECRET":"<64位随机>"}' \
  --force --wait
```

> ⚠️ `--env-params` 是**整体覆盖**：只想加一个变量也必须把现有变量一并写进去，传 `{}` 等于清空。
> 另外该命令会先弹一个「Enable gray deployment?」选项，非交互环境需 `printf '\n' |` 喂默认值（No）。

线上两个密钥已配好（各 64 位十六进制随机串）。轮换后旧令牌会立即失效：电脑端删掉 `.device-token` 重启即自动重新登记，手机端重新用配对码认领一次。

## v1.6.0-rc.11 托管版部署闭环（2026-12-26）

候选包 `dist/candidate-1.6.0-rc.11/relay-managed.zip`（`dist/candidate-*/` 不入库）内含 7 个文件：
`index.js`、`bindings.js`、`bindings.sql`、`cloudbaserc.json`、`package.json`、`package-lock.json`、`Dockerfile`。
`tools/package-candidate.ps1` 已改为自动生成这个完整包，不再漏建表脚本与环境配置。

1. **建表 / RPC**：在环境 `functional-smelt-d7ez3dy225874ca` 的 PostgreSQL 里执行
   [`kuaichuan-relay/bindings.sql`](./kuaichuan-relay/bindings.sql)：建 `kc_private` schema、
   `kc_private.bindings` 表与 `public.kc_binding_v1(operation, args)` 函数（`SECURITY DEFINER`，
   仅 `service_role` 可执行，`anon`/`authenticated` 全部 REVOKE）。脚本是 `BEGIN; ... COMMIT;`，
   已存在时报错属正常，不要删表重跑（会丢设备归属）。
   `bindings.js` 的 `init()` 只做 `IF NOT EXISTS` 兜底，正式权限模型以 SQL 为准。
2. **环境变量**（云托管服务 `relay`）：`KC_API_KEY`、`KC_DEV_SECRET`、
   `KC_SESS_SECRET`（与 `kuaichuan-fn` 必须同串），以及二选一：
   直连 PG 用 `KC_DATABASE_URL`（代码自动识别为 `postgres`）；走托管 RPC 用 `KC_STORE=cloudbase`。
   `PORT` 由平台注入，缺省 80。注意 `tcb ... --env-params` 是整体覆盖，别只传一个变量。
3. **部署**：`cloudbaserc.json` 已带 `envId` 与 `cloudrun.name: relay`，
   可用 `tcb cloudrun deploy -e functional-smelt-d7ez3dy225874ca --service-name relay ...`
   或控制台上传 zip，源码目录 `cloud/kuaichuan-relay/` 可直接作为 `--source`。
4. **自检**：`GET /health` 免鉴权返回 `{"ok":true,"svc":"kuaichuan-relay"}`；
   带 Bearer 的 `{"action":"ping"}` 看 `dbOk`；`kc_binding_v1('check','{}')` 返回 `{"version":1}` 即 RPC 通。
   本地验证用 `cd cloud/kuaichuan-relay && npm test`（直连 PG 与托管 RPC 两种模式都有覆盖）。

> 本机本次只完成到「候选包 + 文档 + 本地测试」；线上建表、环境变量与服务部署需按上面步骤执行，
> 未完成前线上仍是旧 `KC_STORE=mem` 形态，贸然切换会让设备归属记录归零。

### 2026-12-26 部署尝试记录（重要）

- 线上流量一直在 `relay-010`（12/21，旧 `KC_STORE=mem` 版，100%）；新版本部署失败**不会切流**，链路不受影响。
- `relay-011`（12/25 23:05）、`relay-012`（12/26 00:13）、`relay-013` 用的是同一份托管版源码。
  011 / 012 都已 `deploy_failed`，启动日志：「绑定数据库初始化失败，已停止启动：绑定服务暂不可用」，
  即 `bindings.js` 的 `HostedBindings.call()` 里 `app.rdb().rpc('kc_binding_v1',...)` 返回 error 或空 data。
- PG 侧一切正常：`kc_private.bindings` 表在、`check` 返回 `{"version":1}`、`service_role` 有 EXECUTE、0 行数据。
  函数 ACL 只放行 `service_role` 与 owner，anon / authenticated 被 REVOKE，**不要**为绕过而放开它们。
- 加详细错误打印后，`relay-013` / `relay-014` 给出精确根因：
  `[kuaichuan-relay] 绑定服务 RPC 失败：Credentials are invalid ... INVALID_CREDENTIALS data=null`。
  `@cloudbase/node-sdk@4.2.4` 只是 `@cloudbase/js-sdk` 的 node polyfill，SDK 只认
  `TENCENTCLOUD_SECRETID/SECRETKEY/SESSIONTOKEN` 或 `CLOUDBASE_APIKEY`（后者直接作为
  `Authorization: Bearer <apiKey>` 发给网关）；云托管容器不自动注入这些，与 `InternalAccess=close` 无关。
  实测单开 `InternalAccess=open` 的 `relay-014` 仍是 `INVALID_CREDENTIALS`。
- 解决方向：用 `tcb/CreateApiKey`（`KeyType=api_key`）建一把服务端 API Key，注入云托管
  `EnvParams.CLOUDBASE_APIKEY`；或改用 `KC_DATABASE_URL` 直连 PG（需 `VpcConf`）。
  API Key 是管理员级高敏感凭据，只在创建时返回一次明文，务必只写入云端环境变量，
  **严禁**写进源码、日志、聊天或客户端；轮换后要同步更新 `EnvParams` 并重新部署。
- **2026-12-26 09:40 已闭环**：`relay-015` 注入专用 `CLOUDBASE_APIKEY` 后部署成功
  （`Status=normal`、`FlowRatio=100`、`check_eks_virtual_service: succ`）。
  自检 `GET /health` 返回 `{"ok":true,"svc":"kuaichuan-relay","bindingProtocol":1}`（新代码特征字段）；
  PG `kc_private.bindings` 0 行，设备归属表已可用。旧版 `relay-010` 是 `KC_STORE=mem`，
  切换后设备归属记录需手机端用配对码重新认领一次。
  当前 `EnvParams` 含 `KC_DEV_SECRET` / `KC_SESS_SECRET` / `CLOUDBASE_APIKEY`，
  `InternalAccess=open`；`KC_API_KEY` 尚未配置，裸管理员请求会 `401 KC_API_KEY 未配置`，
  设备令牌与小程序会话两条正常链路不受影响。
- **2026-12-26 10:45 relay-016（退出即下线）**：`heartbeat` 新增 `offline:true` 分支——只把设备
  `lastSeen` 清零（保留设备名 / agents / 绑定关系），供电脑端关窗退出前通知。配合手机端
  `link.js` 过期窗口 75 秒（心跳 30 秒）与首页 20 秒定时复核；实测
  `POST {"action":"heartbeat","offline":true,"deviceCode":"886613"}` → `{"ok":true,"offline":true}`。
  部署时**省略 `--env-params`**（CLI 会保留现有 EnvParams，传 `{}` 才会清空）。

## 网关鉴权

电脑端 `gw_call()` 的每个请求都带 `Authorization: Bearer <API Key>`，
relay 用定长比较校验它与服务端 `KC_API_KEY` 是否一致：

| 请求 | 结果 |
|---|---|
| 不带 / 带错 Bearer | `401 {"ok":false,"error":"unauthorized"}` |
| 服务端未配置 `KC_API_KEY` | `503`，拒绝所有请求（不裸奔） |
| `OPTIONS` 预检 | `204` |
| `GET /health` | `200 {"ok":true,"svc":"kuaichuan-relay"}`，免鉴权、不碰数据库，供平台探活 |
| 其余 POST | 全部需要 Bearer |

小程序侧走 `wx.cloud.callFunction(kuaichuan-fn)`，有微信侧身份与会话 token，不需要这道网关鉴权。

> 🔁 **轮换 Key 后**，记得同步更新 exe 同目录的 `.cloudbase-apikey`（或用 `--apikey` 传入），
> 否则 exe 仍带旧值，与新 `KC_API_KEY` 对不上会全部 401。

## 设备隔离与归属校验（2026-12-05，重要）

网关鉴权只管「你是谁」，不管「你动的是谁的设备」。2026-12-05 实测出一条严重的洞：

> `sync` / `poll` 拉待执行命令时**没按 `deviceCode` 过滤**，而 `claim` 对任何码（包括不存在的）
> 都会凭空建档并签发会话令牌。于是**零凭据**就能：`claim(瞎编码)` 拿令牌 →
> `send(瞎编码, 任意 shell)` → 电脑端把命令当自己的执行完（实测 `done(exit 0)`）。

现在 relay 侧三处都收紧了，exe 侧另有一道兜底（`gw_handle` 丢弃 `deviceCode` 不是本机的命令）：

| 位置 | 规则 |
|---|---|
| `poll` / `sync` | 必须带 `deviceCode`，查询条件加 `deviceCode` 过滤；不带码一律返回空活 |
| `term_in` / `agent_in` / `term_read` | 同上，按设备过滤；`term_read` 老客户端不带码时从 `uid=pair:<码>` 回推 |
| `send` / `term_send` / `agent_send` / `term_shell_set` / `term_restart` / `term_read` / `get` / `update` | 走 `requireOwner()`：电脑端（设备令牌）必须操作自己那台；手机端 uid 必须等于该设备 `owner`；匿名直接拒 |
| `claim` | 设备未归属时**必须**对上 `confirmCode`（以前不传就能跳过校验）；已归属保持老行为 |

> 仍然存在的设计取舍：**知道配对码就能接管这台电脑**（`claim` 即认领）。
> 所以配对码必须当密钥看——现由 `dist/.device-code` 决定（`.gitignore:dist/.device-code`），
> 启动脚本 `launch.cmd` 动态读取，仓库里只见回落值 `886613`。别把真码提交进仓库。

## 部署步骤（旧云函数路径，保留作历史参考；新部署走上一节的托管版闭环）

1. CloudBase 控制台 → **云函数** → HTTP 云函数（Node.js）
2. 用 [`kuaichuan-relay/index.js`](./kuaichuan-relay/index.js) 全文替换在线代码
3. 在函数配置里添加环境变量 `KC_API_KEY`、`KC_DEV_SECRET`、`KC_SESS_SECRET`（后两者都要随机长串，且 `KC_SESS_SECRET` 与 `kuaichuan-fn` 一致）
4. 部署；`kuaichuan-fn` 同样要配 `KC_API_KEY` 与 `KC_SESS_SECRET` 后重新部署
5. 打开 HTTP 网关，给函数配一条路径，拿到完整地址
6. 自检（注意带 `Authorization`）：

```bash
curl -s -X POST "https://<网关地址>" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <KC_API_KEY>" \
  -d '{"action":"ping"}'
# 期望：{"ok":true,"svc":"kuaichuan-relay","sdk":"fetch",...}
```

7. 电脑端启动：`kuaichuan.exe --gw <网关地址> --code <配对码>`

## 接口一览（POST，JSON body 的 `action` 字段）

| 分类 | action | 说明 |
|---|---|---|
| 自检 | `ping` / `devices` | 连通自检 / 设备列表 |
| 命令 | `poll` `send` `get` `update` | 拉 pending、投递、查单条、回写 stdout/exitCode |
| 心跳 | `heartbeat` | 每 12 秒更新 devices |
| 终端 | `term_in` `term_ack` `term_push` `term_send` `term_read` | 输入帧、确认、输出帧、投递按键、读最新画面 |
| 终端 | `term_shell_set` `term_shell_get` `term_restart` | 切换 / 查询 shell、请求重建会话 |
| 智能体 | `agent_in` `agent_send` `agent_reply` `agent_result` | 拉待办、投递提问、回写答复、查结果 |
| 设备自管 | `device_self_status` `device_self_release` | 凭配对码查绑定状态 / 解绑 |

除 `GET /health` 与 `OPTIONS` 外，所有接口都要 `Authorization: Bearer`。

## 状态（2026-11-16 校对）

- ✅ 两个云函数的新代码**已部署上线**（`Active`），环境变量已注入
- ✅ 线上实测：匿名 POST `401 unauthorized`；带新 Key `ping` `200` + `dbOk:true`；
  `GET /health` `200`；`kuaichuan-fn` 的 `ping` 返回 `dbOk:true`、
  `whoami` 假 token 返回「登录已过期」（证明 `KC_SESS_SECRET` 已生效）
- ✅ 旧 API Key 已吊销，环境里只剩一把新 Key；**旧客户端必须换 `.cloudbase-apikey` 并重启进程**
- ⚠️ 再次改代码后仍需重新部署；改环境变量要等部署完成才生效
- CORS 仍是 `*`（方便调试），已有 Bearer 鉴权兜底；若要更严格可收紧到白名单域名
- 轮询仍是 600ms 级（小程序侧 800ms），`wx-server-sdk` 的 `watch` 在该环境不可用

## 2026-11-16 安全整修记录

| 步骤 | 动作 |
|---|---|
| 1 | 两处内联 `const KEY` → `process.env.KC_API_KEY`；会话密钥占位符 → `process.env.KC_SESS_SECRET`（缺失即失败） |
| 2 | `.gitignore` 的 `!releases/*` 改为白名单，挡住密钥 / `gw.log` / `.kc-*` / 调试 exe |
| 3 | relay 增加 Bearer 定长比较校验 + 免鉴权 `GET /health`；OPTIONS 预检保留 |
| 4 | 云端：新建新 Key → 注入环境变量 → 同步本机三处 `.cloudbase-apikey` → 部署两个函数 → 全绿验证 → **最后**吊销旧 Key |

顺序是「先造新的、最后删旧的」，全程无链路空窗。旧 Key 字符串仍留在公开仓库历史中（已失效），
历史清理需 `force push`，**未经明确授权不做**。

## 一个提醒

云函数运行时没有 `wx-server-sdk` 的推送能力，所以走 `fetch` + HTTP 数据 API + 轮询，
别指望改几行就变实时。`ping` 返回的 `sdk` 字段现在是 `fetch`。
