# Privacy / 隐私说明

[English](#english) · [简体中文](#简体中文)

<a id="english"></a>

## What stays on your computer

StablEdge Me has no accounts. Your conversations, files, workspaces, knowledge base, memory, settings and usage records are stored only on your computer.

API keys are stored in your operating system's credential store (Windows Credential Manager). They are never put into the model's context or into configuration files, and each key is only sent to the address you confirmed when you saved it. This is not a hard boundary, though: any program running as your user on this computer, including commands the agent runs, could in principle read the credential store.

On Windows, when the credential store is not available, for example when you use StablEdge Me in a session signed in over SSH or WinRM, credentials fall back to plain-text files in `%LOCALAPPDATA%\StablEdge Me\credentials`, protected only by the file permissions of your user account.

## Where Me connects

| Address                                      | When                                                                                                                                                                                                                                                                                                                                            | What is sent                                                                                                                                                  |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The model providers you configure            | Every model call                                                                                                                                                                                                                                                                                                                                | That request, sent directly from your computer to the provider. It does not pass through our servers.                                                         |
| `github.com` (and GitHub's download servers) | Update checks and downloads                                                                                                                                                                                                                                                                                                                     | Nothing about you: the app downloads the update manifest `latest.json`, the update notice `update-policy.json` and, when you update, the signed installer.    |
| `stabledge.cn`                               | Update checks and downloads; mirror for mainland China, used only when GitHub cannot be reached                                                                                                                                                                                                                                                 | Same as `github.com`: nothing about you; the app downloads `latest.json`, `update-policy.json` and, when you update, the signed installer.                    |
| `stats.stabledge.com`                        | Not in 0.4.6. From the next version: at most once a day                                                                                                                                                                                                                                                                                         | The anonymous usage statistics below.                                                                                                                         |
| `stats.stabledge.com`                        | Not in 0.4.6. From the next version: only when you submit feedback                                                                                                                                                                                                                                                                              | The feedback you write, see below.                                                                                                                            |
| `relay.stabledge.com`                        | Not live yet in 0.4.6 (phones can only pair on the same local network until it is; no upgrade needed once it goes live). Only after you pair a phone: while you are pairing, or while a paired phone is connected (the app then keeps one control connection open). The phone feature is on by default; nothing is sent until you pair a phone. | Messages between your phone and your computer, through an encrypted relay that keeps no data.                                                                 |
| Your local network (incoming)                | After you pair a phone, while the phone feature is on                                                                                                                                                                                                                                                                                           | The app listens on a TLS port on your local network that only paired phones can use, and sends your computer name and your conversations to the paired phone. |

If any of these services is unreachable (offline, isolated network, service not deployed yet), Me keeps working and does not show errors. Pairing a phone falls back to the local network. To stop all phone connections, turn off "Allow phone connections" in the "StablEdge for phone" panel. This disconnects every phone at once and stops listening on the local network.

### Only when you use a feature

These connections are made only when you use the feature in question. If you never use it, the app never connects there.

| Address                                                                      | When                                                                                                                 | What is sent                                                 |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `www.baidu.com`, `www.google.com`                                            | The agent uses its web search tool                                                                                   | The search terms                                             |
| Websites you or the agent choose                                             | The agent browses or fetches a web page                                                                              | The page request                                             |
| `skills.sh` and GitHub                                                       | You browse or install third-party skills                                                                             | Search queries and downloads                                 |
| `api.github.com`, `github.com/login/device`, the Gitee API                   | You use the Git hosting features or sign in to GitHub with a device code                                             | Repository operations; sign-in (no secret stored in the app) |
| `ilinkai.weixin.qq.com`                                                      | You connect a WeChat channel                                                                                         | Sign-in and messages                                         |
| Open platforms of Feishu/Lark, Slack, Discord, Telegram, DingTalk, QQ, WeCom | You set up that chat channel                                                                                         | Messages sent and received through it                        |
| `huggingface.co`, `hf-mirror.com`, `modelscope.cn`, GitHub                   | You install a plugin with a local AI model (such as speech recognition or text to speech) and it downloads the model | Download requests                                            |
| `docs.qq.com`                                                                | You use the Tencent Docs plugin                                                                                      | Document operations                                          |
| `mcp.linear.app`                                                             | You enable Linear in the MCP catalog                                                                                 | MCP requests                                                 |
| Content delivery networks named by the page                                  | You preview an HTML file and the preview's security level allows external resources                                  | Requests for those resources                                 |

The agent's requests to other websites are made on your behalf and are visible in the conversation.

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

StablEdge Me 没有账号。对话、文件、工作区、知识库、记忆、设置和用量记录都只存在你的电脑上。

API Key 存在操作系统的凭据库里（Windows 凭据管理器），不会进模型的上下文，也不写进配置文件；每把 Key 只会发往你保存时确认过的地址。但这不是硬隔离：这台电脑上以你的身份运行的程序，包括 Agent 执行的命令，理论上都能读到凭据库。

在 Windows 上，如果凭据库用不了，比如通过 SSH 或 WinRM 登录后使用 StablEdge Me，凭据会退回存成明文文件，位置是 `%LOCALAPPDATA%\StablEdge Me\credentials`，只靠你这个用户账号的文件权限保护。

## Me 会连接哪些地方

| 地址                                     | 什么时候                                                                                                                                                                                                 | 发送什么                                                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 你配置的模型服务商                       | 每次调用模型                                                                                                                                                                                             | 这一次请求，从你的电脑直接发给服务商，不经过我们的服务器                                                           |
| `github.com`（以及 GitHub 的下载服务器） | 检查更新、下载更新                                                                                                                                                                                       | 不发送任何关于你的信息：只下载更新清单 `latest.json`、更新通知 `update-policy.json`，更新时下载签过名的安装包      |
| `stabledge.cn`                           | 检查更新、下载更新；国内备用地址，GitHub 连不上时才连                                                                                                                                                    | 和 `github.com` 一样，不发送任何关于你的信息：只下载 `latest.json`、`update-policy.json`，更新时下载签过名的安装包 |
| `stats.stabledge.com`                    | 0.4.6 不连。下一版起每天最多一次                                                                                                                                                                         | 下面的匿名使用统计                                                                                                 |
| `stats.stabledge.com`                    | 0.4.6 不连。下一版起只在你提交反馈时                                                                                                                                                                     | 你填写的反馈，见下文                                                                                               |
| `relay.stabledge.com`                    | 0.4.6 时尚未上线（在此之前手机只能在同一局域网内配对，上线后无需升级）。配对手机后才会连：正在配对时，或者已配对的手机连着时（这时会保持一条控制连接）。手机功能默认开着，没配对过手机就不会发任何东西。 | 手机和电脑之间的消息，经加密中转，不保留数据                                                                       |
| 你所在的局域网（入站）                   | 配对手机后，只要手机功能开着                                                                                                                                                                             | 在局域网上监听一个 TLS 端口，只有配对过的手机能用；会把电脑名和对话内容发给已配对的手机                            |

这些服务连不上时（断网、内网隔离、服务还没部署），Me 照常使用，也不报错；配对手机会退回局域网。想切断所有手机连接，在「StablEdge 手机」面板里关掉「允许手机连接」，会立即断开所有手机，并停止监听局域网端口。

### 用到某个功能时才会连

下面这些只在你用到对应功能时才会连，不用就不会连。

| 地址                                                         | 什么时候                                                       | 发送什么                         |
| ------------------------------------------------------------ | -------------------------------------------------------------- | -------------------------------- |
| `www.baidu.com`、`www.google.com`                            | Agent 用联网搜索工具时                                         | 搜索词                           |
| 你或 Agent 选定的网站                                        | Agent 浏览或抓取网页时                                         | 网页请求                         |
| `skills.sh` 和 GitHub                                        | 你浏览或安装第三方技能时                                       | 搜索请求和下载请求               |
| `api.github.com`、`github.com/login/device`、Gitee API       | 你用 Git 仓库功能，或用设备码登录 GitHub 时                    | 仓库操作、登录（应用里不存密钥） |
| `ilinkai.weixin.qq.com`                                      | 你接入微信渠道时                                               | 登录和消息                       |
| 飞书、Slack、Discord、Telegram、钉钉、QQ、企业微信的开放平台 | 你配置了对应的聊天渠道后                                       | 经该渠道收发的消息               |
| `huggingface.co`、`hf-mirror.com`、`modelscope.cn`、GitHub   | 你安装带本地 AI 模型的插件（如语音识别、语音合成）并下载模型时 | 下载请求                         |
| `docs.qq.com`                                                | 你用腾讯文档插件时                                             | 文档操作                         |
| `mcp.linear.app`                                             | 你在 MCP 目录里启用 Linear 时                                  | MCP 请求                         |
| 网页里指定的 CDN                                             | 你预览 HTML 文件，并且预览的安全档位允许加载外部资源时         | 这些资源的请求                   |

Agent 访问别的网站时，这些请求是替你发出的，在对话里看得到。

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
