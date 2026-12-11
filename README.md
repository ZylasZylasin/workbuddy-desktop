> 作者：Zylas ｜ GitHub：https://github.com/ZylasZylasin ｜ 个人站：https://www.zzoppi.top

# WorkBuddy Desktop

<p align="center"><img src="docs/images/workbuddy-desktop-ui.webp" width="860" alt="控制台：账号池状态、积分余额与事件时间线"><br><sub>控制台：账号池状态、积分余额与事件时间线</sub></p>


把 [workbuddy2api-panel](https://github.com/linguo2625469/workbuddy2api-panel) 的网关能力包成一个 Windows 桌面程序：双击即用，账号在程序内登录，多账号自动调度，限流 / 余额不足 / 授权失效自动换号并推送到邮箱。

> 薄壳思路：**不改上游一行源码**。上游发新版只需替换 `wb2api.exe`，壳无需跟着改。

## 它做了什么

| 能力 | 实现 |
|---|---|
| Windows 桌面程序 | Electron 壳，托盘常驻，单实例，关窗最小化 |
| 网页登录账号 | 程序内窗口走**官方 OAuth 设备授权**，登录完成由上游自己落盘凭证并热加载，壳不触碰 token |
| 多账号 | 账号池由上游 `auths/` 目录托管，壳只读 `/status` |
| 网页调度 | 一键打开完整面板（独立窗口，不受 `frame-ancestors` 限制） |
| 限流自动切换 | 上游已有：429 软冷却 600s 起指数退避封顶 2h，`6004` 冷却到上游重置时刻 |
| 余额不足自动切换 | 上游已有：402 硬冷却到次日 04:00，签到回血后自动解冻 |
| 选号 | 上游已有：过滤冷却/熔断/在途 → 成本分层 → 快过期加权 → 加权随机 → 全池冷却时顶班 |
| **邮件告警** | **本项目新增**：SMTP + HTML 模板 + 静默期去重 + 日报 |
| **桌面通知** | **本项目新增**：原生 toast，点击回到控制台 |
| **余额耗尽预测** | **本项目新增**：按近 N 小时消耗速率算 ETA，提前告警 |
| **账号快捷操作** | 顶栏统一「全部签到 / 刷新余额」；每张账号卡片下方可单独签到、查余额、禁用或复活 |

## 安装

本项目在 Releases 提供三个分发物，按你的需要下载：

| 分发物 | 文件名 | 适合谁 |
|---|---|---|
| **安装版（推荐）** | `WorkBuddy-Desktop-Setup-1.1.2.exe`，或规范包 `workbuddy-desktop-setup-1.1.2-windows-x64.zip` | 想要开始菜单 / 桌面快捷方式、可卸载的普通用户 |
| **免安装版** | `workbuddy-desktop-1.1.2-windows-x64.zip` | 不想写入系统、解压即用的用户 |
| **源码包** | `workbuddy-desktop-repo-1.1.2.zip` | 想改代码、自己构建或 Push 的开发者 |

**安装版**：双击 `WorkBuddy-Desktop-Setup-1.1.2.exe`，装到 `%LOCALAPPDATA%\Programs\WorkBuddy Desktop`，不需要管理员权限，装完桌面和开始菜单都有快捷方式。若下载的是规范包 `workbuddy-desktop-setup-1.1.2-windows-x64.zip`，先解压再双击里面的同名 exe。

**免安装版**：解压 `workbuddy-desktop-1.1.2-windows-x64.zip`，双击顶层目录里的 `WorkBuddy Desktop.exe`，无需安装。

两种运行形态都**已内置网关**（由上游 v1.13.0 源码交叉编译的 `wb2api.exe`），不需要另装 Node，也不要去 Releases 下二进制。首次启动会在 `%APPDATA%\workbuddy-desktop\runtime\` 自动生成 `config.json`（含随机 `api_key`）和账号目录。

## 从源码构建

1. 装 [Node.js](https://nodejs.org/) 18+
2. 把上游 `wb2api.exe` 放进 `runtime\`（仅打包时需要，`runtime\` 不纳入版本库）
3. 构建：

```powershell
npm install
npm start          # 开发态直接跑
npm run dist       # 出安装包（dist\ 下 NSIS + 便携版）
```

国内网络如果 `npm install` 卡在 Electron 下载：

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
npm install
```

## 第一次使用

1. 程序启动后自动拉起网关，左下的状态点变绿
2. 点「＋ 添加账号」，弹出程序内登录窗，用 WorkBuddy 账号完成登录
3. 登录成功后窗口自动关闭、账号热加载进池，列表里立刻出现
4. 想批量管理、看用量曲线、调选号参数，点「打开完整面板」

## 告警

### 事件

| 事件 | 触发条件 | 级别 |
|---|---|---|
| 全池不可用 | `total > 0` 且 `healthy == 0` | critical |
| 账号授权失效 | `disabled` 且原因含 12153 / session | critical |
| 账号被禁用 | 首次进入 `disabled` | critical |
| 余额不足 | `cool_kind = hard_credit`（上游 402） | warn |
| 触发限流 | `cool_kind = soft_rate`（上游 429） | warn |
| 账号熔断 | `cool_kind = breaker` | warn |
| 积分低于阈值 | 已查过余额且 `credits <= lowCreditThreshold` | warn |
| 积分清零 | 已查过余额且 `credits <= 0` | warn |
| **积分已恢复** | 余额从已确认的 0 回升到正数 | info |
| **余额将耗尽** | 剩余积分 ÷ 消耗速率 < `etaHours` | warn |
| 可用账号偏少 | `healthy/total <= lowHealthyRatio` | warn |
| 模型级限流 | `rate_limited_models` 非空 | info |
| 账号恢复 / 全池恢复 | 从冷却或禁用回到可用 | info |
| 本地网关无响应 | 连续 3 次拉 `/status` 失败 | critical |

> **关于余额为 0**：上游网关刚启动、或账号刚加入时还没查过余额，`credits` 是 Go `int64` 的零值，`credits_total = 0` 表示「未知」。这种情况下**不会**报积分清零或低积分——避免收到一封「积分归零」邮件、回头看面板却显示 781 的困惑。只有确实查过余额（`credits_total > 0` 或 `credits > 0`）且为 0 才算清零；回升时会额外发一条「积分已恢复」回执。

### 去重规则

- 同一个 `事件类型 + 账号` 在静默期内只发一次（默认普通 30 分钟、严重 5 分钟）
- 一轮里多个事件合并成**一封**邮件，桌面通知最多弹 3 条，其余合并成摘要
- 账号恢复时清空它的静默状态，所以「恢复 → 再次异常」能立刻再报
- 时间线只记录**真正发出去**的事件，持续状态不会被 15 秒轮询刷屏

### SMTP

支持 QQ / 163 / 企业微信邮箱 / 自建。QQ 邮箱要填**授权码**不是登录密码。

| 服务 | 服务器 | 端口 | SSL |
|---|---|---|---|
| QQ | smtp.qq.com | 465 | 勾选 |
| 163 | smtp.163.com | 465 | 勾选 |
| Gmail | smtp.gmail.com | 587 | 不勾 |
| 企业微信 | smtp.exmail.qq.com | 465 | 勾选 |

密码用 Electron `safeStorage`（Windows 上是 DPAPI，绑定当前 Windows 用户）加密后存盘，配置接口只回传「有没有设置过」。

## 目录

```
%APPDATA%\WorkBuddy Desktop\
├─ settings.json        # 壳的配置（端口、阈值、SMTP）
├─ runtime\
│  ├─ config.json       # 上游配置（api_key 在这里）
│  ├─ auths\            # 账号凭证，上游写入，明文 accessToken/refreshToken
│  ├─ data\             # 账号池状态 state.json
│  └─ logs\sidecar.log  # 网关日志
```

安装目录只读，所以默认所有可写数据都在 `%APPDATA%`。

### 自定义数据目录与网关位置

「设置 → 路径」里可以分别指定数据目录和 `wb2api.exe` 的位置，点「浏览…」选目录或文件，再点「应用路径」。

- 更换数据目录时，程序会把 `settings.json` 和整个 `runtime\`（含账号凭证）**复制**到新位置，旧目录保留不删，确认无误后可自行删除，因此中途出错也能回退。目标目录已有同名内容时不会覆盖。
- 网关程序留空表示使用程序内置版本；指向自己的 exe 后，升级时替换那个文件即可。
- 引导文件 `location.json` 始终留在默认 `%APPDATA%\workbuddy-desktop\`（只有几百字节），记录你指定的两个路径。这样无论数据搬到哪个盘，程序都能找到配置。
- 路径变更后程序会**自动重启**，因为网关工作目录和日志路径是在启动时解析的。

### 告警邮件

邮件正文是 HTML 卡片式排版（统计卡、严重度徽章、账号状态表），同时附纯文本备选，兼容 Outlook / QQ / 163 / Gmail。告警页的「测试发信」会发一封带示例告警卡片的邮件，可直接看排版效果。

## 代码结构

```
main.js                  主进程：窗口 / 托盘 / sidecar / IPC / 内嵌登录
preload.js               contextBridge 白名单
src/paths.js             %APPDATA% 路径解析
src/sidecar.js           wb2api.exe 生命周期（就绪探测、崩溃退避重启）
src/wb-client.js         /panel/api/* 极薄客户端
src/settings.js          配置读写 + DPAPI 密码加密
src/watch/rules.js       纯函数规则引擎（无依赖，可单测）
src/watch/watcher.js     轮询 /status、维护余额历史、喂规则
src/alerts/dispatcher.js 静默期去重、邮件聚合、通知分发
src/alerts/mailer.js     nodemailer + HTML 模板
renderer/                控制台 UI（原生 JS，无框架）
test/                    规则与去重单测
```

## 几个设计决定

**为什么是 Electron 而不是 Wails/Tauri？**
上游面板响应头带 `Content-Security-Policy: frame-ancestors 'none'`，普通 iframe 嵌不进去；Electron 的 `<webview>` 是独立渲染进程，不受这条约束。同时托盘、原生通知、单实例、NSIS 打包在 Electron 里都是一等公民。代价是体积（安装包约 80–90 MB）。

**为什么不自己抓 cookie？**
上游的登录是 OAuth 设备授权：`login/start` 拿官方授权页 → 用户登录 → `login/poll` 轮询到 token → 上游自己写 `auths/`。壳只是在窗口里打开那个页面，全程不接触凭证。这比抓 cookie 更稳，也不会因为伪造会话被风控。

**为什么 sidecar 单独跑，不合并进主进程？**
上游几乎每天发版。合并意味着每次升级都要重新对代码；sidecar 模式下升级只是替换一个 exe。

**为什么告警靠轮询而不是事件推送？**
上游没有 webhook。`/status` 已经包含冷却类型、剩余秒数、熔断、模型锁定、禁用原因，15 秒轮询一次足够，且不增加上游负担。

## 还没做（下一步）

- M3：托盘气泡汇总、sidecar 崩溃自愈后的状态回放、月消耗趋势图
- M4：调度可视化（限流热力图、账号切换时间线）、Webhook 通道（企业微信/飞书/Server酱）
- 自动更新（electron-updater）

## 合规与风险

- 本项目是**非官方**客户端，只在你自己的机器上管理**你自己授权**的账号。上游 README 明确：仅限本人授权账号、本机/私有环境测试，并禁止加壳、捆绑卡密、收费分发。**不要分发、不要售卖。**
- 账号池绕过官方限额本身违反服务条款，存在封号风险。默认并发（`max_in_flight=3`）已经是保守值，不建议调高。
- `auths/*.json` 是明文 token。别把 `%APPDATA%\WorkBuddy Desktop\runtime` 整个目录同步到网盘或代码仓库。告警邮件正文不含任何凭证。

## 关于作者

作者：Zylas ｜ GitHub：https://github.com/ZylasZylasin ｜ 个人站：https://www.zzoppi.top

- GitHub：[https://github.com/ZylasZylasin](https://github.com/ZylasZylasin)
- 个人网站：[https://www.zzoppi.top](https://www.zzoppi.top)
- 联系邮箱：zylas.zzoppi@outlook.com

本项目采用 MIT 许可证，详见 [LICENSE](./LICENSE)。第三方组件声明见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
