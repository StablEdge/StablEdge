# Privacy / 隐私说明

[English](#english) · [简体中文](#简体中文)

<a id="english"></a>

## What stays on your computer

StablEdge Me has no accounts. Your conversations, files, workspaces, knowledge base, memory, settings and usage records are stored only on your computer. API keys are stored in your operating system's keychain; the agent never sees them in plain text, and each key is only sent to the address you confirmed when you saved it.

## Where Me connects

| Address                                      | When                                                                                                                                                                                                                                                               | What is sent                                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The model providers you configure            | Every model call                                                                                                                                                                                                                                                   | That request, sent directly from your computer to the provider. It does not pass through our servers.                                                      |
| `github.com` (and GitHub's download servers) | Update checks and downloads                                                                                                                                                                                                                                        | Nothing about you: the app downloads the update manifest `latest.json`, the update notice `update-policy.json` and, when you update, the signed installer. |
| `stabledge.cn`                               | Update checks and downloads; mirror for mainland China, tried before GitHub                                                                                                                                                                                        | Same as `github.com`: nothing about you; the app downloads `latest.json`, `update-policy.json` and, when you update, the signed installer.                 |
| `stats.stabledge.com`                        | Not in 0.4.6. From the next version: at most once a day                                                                                                                                                                                                            | The anonymous usage statistics below.                                                                                                                      |
| `stats.stabledge.com`                        | Not in 0.4.6. From the next version: only when you submit feedback                                                                                                                                                                                                 | The feedback you write, see below.                                                                                                                         |
| `relay.stabledge.com`                        | Not live yet in 0.4.6 (phones can only pair on the same local network until it is; no upgrade needed once it goes live). Only when you open phone pairing, or while a phone is paired and phone connection is on (the app then keeps one control connection open). | Messages between your phone and your computer, through an encrypted relay that keeps no data.                                                              |

If any of these services is unreachable (offline, isolated network, service not deployed yet), Me keeps working and does not show errors. Pairing a phone falls back to the local network.

The agent itself may access other websites when you ask it to (for example web search or browsing). Those requests are made on your behalf and are visible in the conversation.

<a id="usage-statistics-fields"></a>

## Anonymous usage statistics

**StablEdge Me 0.4.6 does not send usage statistics and has no feedback window.** Both arrive in the next version; this section describes what will be sent then, and the release notes of that version will say so.

To understand how many people use StablEdge and on which versions and systems, the app sends at most one anonymous ping per day. Every edition sends it, including the source-available StablEdge Me, self-hosted Team deployments and **builds you compile yourself from source** (reported with source = self-built), and **it cannot be turned off in Settings**. The ping contains only:

| Item                                                                                 | Protocol field  | Example                                   |
| ------------------------------------------------------------------------------------ | --------------- | ----------------------------------------- |
| Random installation ID                                                               | `install_id`    | `7f0c3f5e-2b4d-4c8a-9a3e-1d2f3b4c5d6e`    |
| Edition                                                                              | `product`       | Team / StablEdge Me / Internal test build |
| Build line                                                                           | `flavor`        | Main / Win10 / Linux / Mac                |
| Version                                                                              | `version`       | 0.4.7                                     |
| Operating system type                                                                | `target`        | Windows 11 / Windows 10 / macOS / Linux   |
| CPU architecture                                                                     | `arch`          | x86_64 / aarch64                          |
| Package source                                                                       | `dist`          | Official / GitHub / Self-built            |
| First launch (new install, or first ping after upgrading from an older version)      | `first_run`     | new / existing                            |
| Previous version (only right after an upgrade)                                       | `upgraded_from` | 0.4.6                                     |
| Country/region (derived by the server from the network address; not sent by the app) | —               | CN                                        |

We do **not** collect accounts, e-mail addresses, phone numbers, device IDs, computer or user names, hardware identifiers, language settings, files, paths, conversations or anything you type. The installation ID is random and is not linked to your account, device or hardware, so it cannot identify you.

The server converts the network address to a country/region with an offline database and discards the address immediately; it is never stored or logged. Records tied to an installation ID are kept for at most 180 days; after that only aggregate counts remain.

There is one statistics service inside mainland China and one outside it; the app sends only to the one that matches its installation package. **Statistics received by the server outside China are merged into the server in China.** Before merging, the installation ID is replaced outside China with a fixed pseudonym (the key used for this stays outside China, so the original ID cannot be obtained or derived in China); all other fields are unchanged. Both sides keep the records for 180 days. The content of feedback and reports is not merged; only daily counts are.

If sending fails (offline, isolated network), the app keeps working and shows nothing. The app tells you about this once, on first launch.

Country data by [DB-IP](https://db-ip.com), licensed under CC BY 4.0.

<a id="feedback-window-notice"></a>

## Feedback and reports

This is the notice shown at the bottom of the feedback window, word for word in every edition (other languages are translated from these two):

> When you submit, we receive the category, title, message and optional contact details you enter, plus the app version and system information. If you are signed in, it is also linked to your account and organization. Screenshots, app logs and conversations are uploaded only if you tick them. Contact details are stored encrypted. Your network address is used only to prevent abuse and is not stored. 180 days after a ticket is closed, its message, contact details, attachments and replies are deleted; only the title and category remain.

StablEdge Me has no accounts, so feedback from Me is never linked to an account or organization.

Attachments: Screenshot (`screenshot`), App logs (`log`) and Conversation (`conversation`) are uploaded only when ticked; Add file (`other`) is a file you choose yourself.

Details:

- Version, system, CPU architecture and package source are added by the app and are the same fields as in the usage statistics above.
- Contact details are encrypted with AES-256-GCM and decrypted only when a staff member clicks "Show", which is logged.
- The network address is turned into two one-way digests in memory for rate limiting and abuse blocking, then discarded; it is not stored or logged. The gateway in front of the official service does not log network addresses either.
- If you withdraw a ticket, the content above is deleted immediately instead of after 180 days.
- Operational reports only aggregate daily counts per category, without any content.

## Contact

Questions about privacy: iout@live.com.

---

<a id="简体中文"></a>

## 留在你电脑上的数据

StablEdge Me 没有账号。对话、文件、工作区、知识库、记忆、设置和用量记录都只存在你的电脑上。API Key 存在操作系统的钥匙串里，Agent 看不到明文；每把 Key 只会发往你保存时确认过的地址。

## Me 会连接哪些地方

| 地址                                     | 什么时候                                                                                                                                                       | 发送什么                                                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 你配置的模型服务商                       | 每次调用模型                                                                                                                                                   | 这一次请求，从你的电脑直接发给服务商，不经过我们的服务器                                                           |
| `github.com`（以及 GitHub 的下载服务器） | 检查更新、下载更新                                                                                                                                             | 不发送任何关于你的信息：只下载更新清单 `latest.json`、更新通知 `update-policy.json`，更新时下载签过名的安装包      |
| `stabledge.cn`                           | 检查更新、下载更新；国内备用地址，先试这里再试 GitHub                                                                                                          | 和 `github.com` 一样，不发送任何关于你的信息：只下载 `latest.json`、`update-policy.json`，更新时下载签过名的安装包 |
| `stats.stabledge.com`                    | 0.4.6 不连。下一版起每天最多一次                                                                                                                               | 下面的匿名使用统计                                                                                                 |
| `stats.stabledge.com`                    | 0.4.6 不连。下一版起只在你提交反馈时                                                                                                                           | 你填写的反馈，见下文                                                                                               |
| `relay.stabledge.com`                    | 0.4.6 时尚未上线（在此之前手机只能在同一局域网内配对，上线后无需升级）。只在你打开手机配对时，或者已经配对过手机、并开着手机连接时（这时会保持一条控制连接）。 | 手机和电脑之间的消息，经加密中转，不保留数据                                                                       |

这些服务连不上时（断网、内网隔离、服务还没部署），Me 照常使用，也不报错；配对手机会退回局域网。

你让 Agent 去访问别的网站时（比如联网搜索、浏览网页），这些请求是替你发出的，在对话里看得到。

<a id="使用统计字段"></a>

## 匿名使用统计

**StablEdge Me 0.4.6 不发送使用统计，也没有意见反馈窗口。** 这两项从下一版开始提供；本节写的是届时会发送的内容，那一版的更新说明里也会写明。

为了了解有多少人在用 StablEdge，以及大家用的是哪个版本、什么系统，应用每天最多发送一次匿名统计。所有版本都会发送，包括源码公开的个人版 Me、客户自己部署的团队版，以及**从源码自行编译的版本**（来源会标为「自行编译」），**设置里不能关闭**。发送的内容只有下面这些：

| 对外名称                                       | 协议字段        | 例子                                    |
| ---------------------------------------------- | --------------- | --------------------------------------- |
| 随机安装编号                                   | `install_id`    | `7f0c3f5e-2b4d-4c8a-9a3e-1d2f3b4c5d6e`  |
| 产品形态                                       | `product`       | 团队版 / 个人版 Me / 内部测试版         |
| 构建线                                         | `flavor`        | 主线 / Win10 / Linux / Mac              |
| 版本号                                         | `version`       | 0.4.7                                   |
| 操作系统类型                                   | `target`        | Windows 11 / Windows 10 / macOS / Linux |
| 处理器架构                                     | `arch`          | x86_64 / aarch64                        |
| 安装包来源                                     | `dist`          | 官方 / GitHub / 自行编译                |
| 是否首次启动（全新安装或老版本首次接入）       | `first_run`     | new / existing                          |
| 升级前的版本号（仅刚升级时）                   | `upgraded_from` | 0.4.6                                   |
| 国家或地区（服务端由网络地址换算，客户端不发） | ——              | CN                                      |

我们**不会**收集账号、邮箱、手机号、设备编号、电脑名、用户名、硬件信息、语言设置、文件、路径、对话或任何你输入的内容。安装编号是随机生成的，和你的账号、设备、硬件都没有关系，无法用来认出你。

服务器收到请求时，会用离线地理库把网络地址换算成国家或地区，然后立即丢弃网络地址，不保存、不写日志。和安装编号对应的记录最多保留 180 天，之后只留下不含编号的汇总数字。

统计服务在中国境内和境外各有一套，应用只发给安装包对应的那一套。**境外服务器收到的统计会汇总到中国境内的服务器**：汇总前先在境外把安装编号换成另一个固定的假名（换算用的密钥只留在境外，境内拿不到原来的编号，也反推不出来），其余字段不变；两边的保留期都是 180 天。意见反馈和举报的内容不汇总，只汇总每天的数量。

发送失败（比如断网、内网隔离）不会影响使用，也不会提示。应用第一次启动时会提示一次。

国家和地区数据来自 [DB-IP](https://db-ip.com)（CC BY 4.0）。

<a id="反馈窗口说明"></a>

## 意见反馈和举报

下面这段就是反馈窗口底部常驻显示的说明，各版本一字不差（其余语种按这两份翻译）：

> 提交后，我们会收到你填的分类、标题、正文和联系方式（可不填），以及应用版本和系统信息；登录时还会关联你的账号和所在公司。截图、运行日志、对话记录只有勾选后才会上传。联系方式加密保存；网络地址只用来防止刷单，不保存。工单关闭 180 天后，正文、联系方式、附件和往来消息会被删除，只留标题和分类。

StablEdge Me 没有账号，所以 Me 提交的反馈不会关联任何账号或公司。

附件的叫法：截图（`screenshot`）、运行日志（`log`）、对话记录（`conversation`）要勾选同意才传；「添加文件」（`other`）是你自己选的文件。

补充说明：

- 版本、系统、处理器架构、安装包来源由应用自动带上，和上面使用统计的字段一致。
- 联系方式用 AES-256-GCM 加密保存，只有处理人员点「查看」时解密，并留下记录。
- 网络地址只在内存里换成两个单向摘要用来限流和拦截刷单，然后丢弃，不进数据库、不写日志；官方服务前面的网关访问日志也不记网络地址。
- 你撤回工单时，上面要删的内容立刻删，不等 180 天。
- 运营数据里只汇总每天各分类的数量，不含内容。

## 联系我们

隐私相关问题：iout@live.com。
