# 第三方组件声明 / Third-Party Notices

本项目（WorkBuddy Desktop）是桌面壳程序，自身代码采用 MIT 许可证。
以下第三方组件按其各自许可证分发，版权归原作者所有。本项目作者不对这些组件主张权利。

| 组件 | 用途 | 许可证 | 原作者 / 来源 |
|---|---|---|---|
| Electron 33.x | 桌面运行时（窗口、托盘、通知、IPC） | MIT | Microsoft / Electron contributors，https://github.com/electron/electron |
| Chromium / Node.js（随 Electron 内置） | 渲染引擎与运行时 | BSD-3-Clause / MIT | The Chromium Authors / Node.js contributors |
| nodemailer 6.9.x | SMTP 邮件发送 | MIT-0 | Andris Reinman，https://github.com/nodemailer/nodemailer |
| wb2api（workbuddy2api-panel） | 上游算力网关二进制，**仅在成品包内置**；源码包不含 | MIT | 原作 Sliverkiss（https://github.com/Sliverkiss/workbuddy2api），fork 维护者 linguo2625469（https://github.com/linguo2625469/workbuddy2api-panel） |

## 上游声明（原文摘要）

上游 `workbuddy2api-panel` 的 LICENSE 载明：

> Copyright (c) 2026 Sliverkiss (original project: https://github.com/Sliverkiss/workbuddy2api)
> Copyright (c) 2026 linguo2625469 (this fork: https://github.com/linguo2625469/workbuddy2api-panel)
> MIT License.

本项目未修改上游二进制，仅通过 HTTP 调用其本地 API。使用前请阅读上游仓库的完整声明。
本项目为非官方客户端，仅限管理你自己授权的账号，请勿用于分发或售卖。
