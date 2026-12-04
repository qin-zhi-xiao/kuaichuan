# kuaichuan-relay · 微信云托管部署说明

这个目录本身就是一个能跑的容器服务：`index.js` 用 `http.createServer` 起 HTTP 服务，
`Dockerfile` 把它打成 `node:20-alpine` 镜像，`/health` 不碰数据库、专供平台探活。

## 为什么搬到云托管

| | 云函数（现在的 kuaichuan-fn） | 云托管（本目录） |
|---|---|---|
| 超时 | 3 秒，长轮询/终端同步必被砍 | 可配到分钟级，`sync` 的 hold 25000ms 才跑得动 |
| 计费 | 按调用次数，空轮询也烧钱（11 月烧到 171.6 元） | 按实例时长，0.25 核 0.5G ≈ 21 元/月，闲置缩到 0 |
| 长连接 | 不支持 | 支持（容器里可以自己 hold） |
| 调用方式 | `wx.cloud.callFunction` | `wx.cloud.callContainer` 或直接 HTTPS |

## 部署步骤

1. 控制台：<https://tcb.cloud.tencent.com/dev?envId=eval-lifecycle-d7gf433u22f6c2405>
   —— 需要**微信公众平台账号扫码登录**（普通 Edge 会显示「浏览器版本过低」，用 Chrome 或调试 Edge）。
2. 左侧「云托管」→「新建服务」：
   - 服务名：`kuaichuan-relay`
   - 部署方式：**本地代码 / 代码包上传**，上传本目录（含 `Dockerfile`、`index.js`、`package.json`）
   - 端口：`80`（云托管会注入 `PORT`；代码读 `process.env.PORT || 9000`）
   - 实例规格：`0.25 核 0.5G` 够用；**演示期间最小实例设 1**（设 0 会冷启动 3–10 秒）
3. 环境变量（服务 → 设置 → 环境变量）：

   | 变量 | 值 | 说明 |
   |---|---|---|
   | `KC_API_KEY` | 云开发 API Key | 既当数据库凭据，也当 exe 的 Bearer 鉴权凭据 |
   | `KC_SESS_SECRET` | 随机长串 | 只有复用登录会话时才需要 |

4. 打开「公网访问」，拿到默认域名，形如
   `https://kuaichuan-relay-<hash>.ap-shanghai.app.tcloudbase.com`
5. 自检：

   ```bash
   curl -s https://<你的域名>/health
   # 期望 {"ok":true,"svc":"kuaichuan-relay"}

   curl -s -X POST https://<你的域名>/ \
     -H "Content-Type: application/json" \
     -H "Authorization: Bearer <KC_API_KEY>" \
     -d '{"action":"ping"}'
   # 期望 ok:true
   ```

6. 电脑端改指新域名：
   `kuaichuan.exe --gw https://<你的域名> --code <配对码>`
   （或改 `pc/src/main.rs:36` 的 `DEFAULT_GW` 后重新编译）
7. 小程序改走云托管：把 `src/utils/relay.js:23` 的 `CONTAINER` 填成 `'kuaichuan-relay'`，
   之后所有云端调用走 `wx.cloud.callContainer`，不再经过 3 秒超时的云函数。

## 鉴权（三种都认）

| 调用方 | 凭据 | 结果 |
|---|---|---|
| 电脑端 exe | `Authorization: Bearer <KC_API_KEY>` | 全权 |
| 电脑端 exe（新） | `x-kc-device: <设备令牌>` | 只能动自己那台 |
| 小程序（云托管） | 平台注入的 `x-wx-openid` | 按 openid 当 uid，不需要客户端带密钥 |

不带任何凭据 → `401 {"ok":false,"error":"unauthorized"}`。
`GET /health` 和 `OPTIONS` 免鉴权。

> 2026-11-29 的改动：relay 新增「认 `x-wx-openid`」这条身份，
> 否则小程序走 `callContainer` 会被 401 挡住（客户端不该内嵌 API Key）。
> 本地实测：带该头 `POST {"action":"ping"}` → `{"ok":true,...}`；不带 → `401 unauthorized`。

## 本地先跑一遍

```bash
cd cloud/kuaichuan-relay
PORT=9107 KC_API_KEY=dummy node index.js
curl -s http://127.0.0.1:9107/health     # {"ok":true,"svc":"kuaichuan-relay"}
```

数据库相关动作要真 Key 才能通；`/health` 不需要，用来验证容器本身起得来。
