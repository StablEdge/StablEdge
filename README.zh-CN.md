<p align="center">
  <img src="docs/images/banner-zh.jpg" alt="StablEdge Me：一个真正在你电脑上干活的 AI Agent" width="880" />
</p>

<p align="center">
  StablEdge Me 是运行在你电脑上的 AI 助手。接入自己的模型，让它改代码、跑测试、操作浏览器，或整理 Word、Excel 和 PowerPoint 文件；大任务可以拆给子 Agent 并行做。<br/>
  无需注册 StablEdge 账号，模型请求从本机直接发给你选择的服务商或本地模型。
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=%E4%B8%8B%E8%BD%BD"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/%E7%95%8C%E9%9D%A2%E8%AF%AD%E8%A8%80-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <a href="README.ja-JP.md">日本語</a> · <a href="README.ko-KR.md">한국어</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.fr-FR.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-zh.png" alt="StablEdge Me 主窗口" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.cn"><b>官网</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>下载</b></a> ·
  <a href="#上手三步">上手三步</a> ·
  <a href="#工作原理">工作原理</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>

## 为什么用 StablEdge Me

**你的模型，你的电脑。**
接 OpenAI、Anthropic、DeepSeek、通义千问、Kimi 等服务商、任何 OpenAI 或 Anthropic 兼容的接口，或者本机的 Ollama、vLLM、LM Studio。模型核心作为本地进程随应用启动，请求直接发给服务商。API Key 默认存在系统凭据库里，不会进模型的上下文；而且一把 Key 只会发往你保存它时的那个地址，地址变了要你点头。

**写代码，像带一个工程小组。**
Agent 读懂整个仓库再动手：改代码、跑构建和测试、看报错接着修，直到通过。内置代码编辑器和终端；Git 提交、分支、解冲突都能做；每个对话可以开自己的 worktree，不碰你手上的改动。GitHub Actions、GitLab CI 挂了，它能读失败日志、修好、重跑。还能经 SSH 到远程服务器上干活。在项目里放一份规则文件，它就照你团队的约定写代码。

**不只写代码。**
文件、浏览器、Word、Excel、PowerPoint 也能直接改。每一处改动都按对话记下来，可以整体或部分撤销。高风险操作先问你。

**一个 Agent 带一个团队。**
大任务可以拆给子 Agent 并行：调研型的只读、写报告；动手型的在各自独立的 git 分支上改代码，互不覆盖，审过以后再合并回你的工作区。

**自己扩展自己。**
支持 Skill、插件、MCP 服务器。Agent 可以帮你写一个新的插件或 Skill。代码类改动要你确认后才加载，随时能回退到上一版。

**记得住，找得到。**
本地知识库给你的文档建索引，不上传。长期记忆记住你的偏好和项目约定。对话可以全文搜索，也能定时自动执行。

**离开电脑也能用。**
通过 IM 渠道远程指挥家里的电脑。

**花了多少一目了然。**
按天、模型、对话统计 token 和费用。单价可以自己填，也可以让 Agent 照官方价目表填。

## 演示

**首次启动：接一个模型，马上开聊**

<p align="center"><img src="docs/images/demo/1-setup-zh.gif" alt="首次启动接入模型" width="880" /></p>

**子 Agent 各开分支并行改代码，审过再合并**

<p align="center"><img src="docs/images/demo/3-subagents-zh.gif" alt="子 Agent 并行改代码" width="880" /></p>

**一句话把发票 PDF 汇总成 Excel**

<p align="center"><img src="docs/images/demo/2-office-zh.gif" alt="发票汇总成 Excel" width="880" /></p>

**打开插件创作模式，Agent 给自己写插件，你点头才加载**

<p align="center"><img src="docs/images/demo/4-plugin-zh.gif" alt="Agent 写插件" width="880" /></p>

**Agent 开浏览器替你查资料**

<p align="center"><img src="docs/images/demo/5-browser-zh.gif" alt="Agent 操作浏览器" width="880" /></p>

## 看一看

|                                                                                                        |                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-zh.png" alt="子 Agent 并行" /> **子 Agent 并行**：各自分支，审过再合并 | <img src="docs/images/agent-office-zh.png" alt="Agent 编辑 Excel" /> **改 Office 文档**：直接在表格里改，改动逐格可见 |
| <img src="docs/images/providers-zh.png" alt="模型与服务商" /> **模型与服务商**：向导接入，Key 进钥匙串 | <img src="docs/images/usage-zh.png" alt="用量和费用" /> **用量和费用**：按天、模型、对话统计                          |

## 功能一览

**Agent**

- 多对话、多项目工作区，对话之间可以互相发消息协作
- 子 Agent：调研、快速查询、动手改代码几种角色，后台并行，结果自动送回
- 定时任务：到点自动发起一轮对话
- 长期记忆：个人偏好、项目约定、做事经验分层保存

**写代码**

- 读整个仓库、改代码、跑构建和测试，看报错接着修
- 内置代码编辑器和终端（PowerShell、CMD、bash），长任务放后台，跑完通知
- Git：提交、分支、解冲突；每个对话可以开独立 worktree
- 子 Agent 各在独立分支上改，审过 diff 再合并回工作区
- CI：查看 GitHub Actions、GitLab CI 的状态和失败日志，修好后重跑
- SSH 远程项目：在服务器上读写文件、跑命令
- 项目规则文件：按你的约定写代码；命令要用的密钥走环境变量，不进对话

**在电脑上干活**

- 文件：读、写、搜索，改动可撤销
- 浏览器：Agent 有自己的后台浏览器，也能操作你正在看的页面
- Office：直接读写 Word、Excel、PowerPoint，带版本快照

**模型**

- 本机：Ollama、LM Studio、vLLM、llama.cpp、Xinference、LocalAI
- 云端：OpenAI、Anthropic、DeepSeek、通义千问、Kimi、智谱、豆包、MiniMax、OpenRouter，以及任何 OpenAI 或 Anthropic 兼容的接口（包括 New API 这类网关）

- 用量和费用统计，支持输入、输出、缓存、思考等多维计价

**扩展**

- Skill：内置 Word、Excel、PowerPoint、PDF、Skill 编写、插件编写、主题制作等；也可以从网址、GitHub 或压缩包安装
- 插件：可以有自己的界面和窗口
- MCP：接入任意 MCP 服务器
- 主题：可以自己做主题包

**界面**

- 15 种界面语言
- 多窗口，浅色和深色主题

## 上手三步

1. **下载安装**：到 [Releases](https://github.com/stabledge/stabledge/releases/latest) 下载对应平台的安装包。
2. **接一个模型**：首次启动的向导里选一家服务商，粘贴 API Key，测试通过后选一个默认模型。用本机模型的话，本机服务没开鉴权时 Key 可以留空。Windows 版目前可能连不上本机服务，Linux 和 macOS 版没有这个问题。
3. **交给它一件事**，比如：
   - 「看一下这个项目为什么编译不过，修好并写清楚改了什么」
   - 「把这个文件夹里的发票 PDF 汇总成一张 Excel，按月份分 sheet」
   - 「调研三家竞品的定价，写成一页对比，附上出处」

## 企业团队？试试 StablEdge 官方版

StablEdge 官方版由我们运营，**只面向企业客户，不对个人开放**。企业开通后，成员登录就能用：模型由我们接好、企业统一结算，不用每个人自己找服务商、申请 API Key。还有团队功能：给 AI 员工派任务、看板验收、和同事协作、共享知识库、管理后台。私有化部署规划中，可联系我们。

<p>
  <a href="https://www.stabledge.cn/product/"><b>了解官方版</b></a> ·
  <a href="https://www.stabledge.cn/download/">下载</a> ·
  <a href="mailto:support@stabledge.com">联系我们开通</a>
</p>

## 支持的平台

| 平台                           | 图形版         | 终端版（TUI）                   |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11（x64）         | `.exe`         | 文件名带 `-tui` 的 `.zip`       |
| Linux（x64）                   | `.deb`、`.rpm` | 文件名带 `-tui` 的 `.deb`、`.rpm` |
| macOS 12+（Apple 芯片、Intel） | `.pkg`         | 暂未发布                        |

- 图形版会自动检查更新，每个更新包都有签名校验。终端版暂不自动更新，升级时下载新版本。
- Linux 上图形版和终端版只能装一个。用 `sudo apt install ./<文件>.deb` 或 `sudo dnf install ./<文件>.rpm` 安装，依赖会自动装上。
- Windows 安装包目前仍是 0.4.6 首发版；Linux 和 macOS 包较新，多了几项修复，见[发布说明](https://github.com/stabledge/stabledge/releases/tag/v0.4.6)。
- Me 的数据目录和钥匙串条目与 StablEdge 团队版分开，两者可以装在同一台电脑上。

## 工作原理

```mermaid
flowchart LR
  UI["界面<br/>React"] <--> Host["宿主<br/>Rust · Tauri"]
  Host <--> Agent["Agent 引擎<br/>Python"]
  Agent --> Core["模型核心<br/>本地进程 · mh/"]
  Core --> P1["云端服务商"]
  Core --> P2["本机模型"]
  Host --- KC[("系统钥匙串")]
  Host --- FS[("文件 · 终端 · 浏览器")]
```

- **宿主（Rust）**：所有文件、终端、网络操作都经过它。它负责路径校验、产品目录保护、高风险操作审批和钥匙串读写，Agent 不能绕开。
- **Agent 引擎（Python）**：负责对话、工具调用、子 Agent、记忆和知识库。
- **模型核心（`mh/`）**：把各家服务商的接口统一起来，计算每次调用的用量和费用。它只在本机运行，API Key 由宿主交给它，Agent 看不到。

## 隐私和联网

Me 不需要账号。对话、文件、知识库和 API Key 都留在你的电脑上。

Me 只会连接下面这些地方：

| 连到哪                                   | 什么时候                                                                                                                                                                                         | 发送什么                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| 你配置的模型服务商                       | 每次调用模型                                                                                                                                                                                     | 当次请求的内容，直接发给服务商                                                        |
| `github.com`（以及 GitHub 的下载服务器） | 检查更新、下载更新                                                                                                                                                                               | 不发送任何关于你的信息，只下载更新清单、更新通知和签过名的安装包                      |
| `stabledge.cn`                           | 检查更新、下载更新；国内备用地址，GitHub 连不上时才连                                                                                                                                            | 和 github.com 一样，不发送任何关于你的信息，只下载更新清单、更新通知和签过名的安装包  |
| `stats.stabledge.com`                    | 0.4.6 不连；下一版起每天最多一次                                                                                                                                                                 | 匿名使用统计，见下文                                                                  |
| `stats.stabledge.com`                    | 0.4.6 不连；下一版起只在你提交反馈时                                                                                                                                                             | 你填写的反馈，见 [PRIVACY.md](PRIVACY.md#反馈窗口说明)                                |
| `relay.stabledge.com`                    | 0.4.6 时尚未上线（在此之前手机只能在同一局域网内配对，上线后无需升级）。配对手机后才会连：正在配对时，或者已配对的手机连着时（这时会保持一条控制连接）。手机功能默认开着，没配对过手机就不会连。 | 手机和电脑之间的消息，经加密中转，不保留数据                                          |
| 你所在的局域网（入站）                   | 配对手机后，只要手机功能开着                                                                                                                                                                     | 在局域网上监听一个只有已配对手机能用的 TLS 端口；会把电脑名和对话内容发给已配对的手机 |

这些服务连不上时（断网、内网隔离），Me 照常使用，也不报错。想切断所有手机连接，在「StablEdge 手机」面板里关掉「允许手机连接」，会立即断开所有手机，并停止监听局域网端口。

联网搜索、第三方技能、聊天渠道、带本地模型的插件等功能，只在你用到时才会连对应的地址，完整清单见 [PRIVACY.md](PRIVACY.md)。

### 匿名使用统计

**0.4.6 不发送使用统计，也没有意见反馈窗口，下一版起提供。**

下一版起，应用每天最多发送一次匿名统计，**默认开启，设置里不能关闭**，从源码自行编译的版本也会发送。内容只有：随机安装编号、产品形态、构建线、版本号、操作系统类型、处理器架构、安装包来源、是否首次启动、升级前的版本号；国家或地区由服务器从网络地址换算，网络地址随即丢弃。

**不含任何个人信息**：不收账号、邮箱、手机号、设备编号、电脑名、用户名、硬件信息、文件、路径、对话或任何你输入的内容。

字段的协议名和例子、保留期、境内外服务器怎么处理，见 [PRIVACY.md](PRIVACY.md#使用统计字段)。

## 路线图

- [x] Windows、Linux 图形版和终端版（0.4.6）
- [x] macOS 图形版（0.4.6）
- [ ] macOS 终端版
- [ ] 语音转写、图片和视频生成，接你自己的服务商（0.4.7）
- [ ] 独立的命令行小程序（和终端版不是一个东西）
- [ ] 手机随行 App（电脑端已经能配对和连接手机，默认开着；手机 App 还没公开发布）

想要什么功能，欢迎开 [Issue](https://github.com/stabledge/stabledge/issues) 告诉我们。

## 常见问题

**这是开源软件吗？**
它属于 [Fair Source](https://fair.io)：源码完全公开，你可以自由使用、修改、再分发，只是不能拿它去做和我们竞争的商业产品或服务。每个版本发布满 2 年后，该版本自动转为 Apache-2.0，届时就是标准的开源许可证。

**公司里能用吗？要付费吗？**
能，免费。在公司内部使用是许可证明确允许的。

**必须注册账号吗？**
不用。Me 没有账号体系，装好、接上模型就能用。

**能完全离线用吗？**
接本机模型（Ollama、vLLM 等）时，对话不需要联网。只有检查更新要联网；0.4.6 不发送使用统计，下一版起统计也会在联网时发送。

**API Key 安全吗？**
Key 默认存在操作系统的凭据库里，不写进配置文件，也不会进模型的上下文。一把 Key 只会发往你保存它时确认过的地址。但这不是硬隔离：本机以你的身份运行的程序，包括 Agent 执行的命令，理论上都能读到。Linux 终端版（包括无窗口模式）找不到可用的钥匙串时，或者 Windows 登录会话没有凭据集时（比如部分 SSH、WinRM 会话），Key 会改存成不加密的本地文件，终端版会提示你，见 [PRIVACY.md](PRIVACY.md)。

**和 Team 版能装在同一台电脑上吗？**
能，两者的数据完全分开。

## 许可证

StablEdge Me 采用 [Functional Source License 1.1（ALv2 Future License）](LICENSE)。

- 你可以为任何目的使用、复制、修改、再分发，**唯一的例外是竞争性使用**：把它，或者功能实质相同的东西，作为商业产品或服务提供给别人。
- 自己用、在公司内部用、非商业的教学和研究、为被许可人提供专业服务，都明确允许。
- **每个版本发布满 2 年后，该版本同时按 [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) 提供**，不再有上面那条限制。

仓库里的第三方文件（如 FFmpeg、字体、图标、改过的第三方代码）按各自的许可证授权，不适用 FSL，也不会转为 Apache-2.0，清单见 [NOTICE](NOTICE)。

「StablEdge」「StablEdge Me」「稳定岛」名称和 Logo 是商标，不在上述许可证范围内。分发修改过的版本可以继续用 StablEdge 的名字和图标，条件是：在关于页、下载页或商店页、发布说明里写明「基于 StablEdge Me 修改，非官方版本」，写上修改者，链接回本仓库，并且不得自称官方版。完整条件见 [TRADEMARKS.md](TRADEMARKS.md)。

## 参与贡献

欢迎提 Issue、复现步骤和设计讨论。目前**暂不接受 PR**：贡献者许可协议（CLA）生效后才会开放。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

发现安全问题，请按 [SECURITY.md](SECURITY.md) 私下报告，不要开公开 Issue。

## 联系我们

<img src="docs/images/wechat-qr.png" alt="微信二维码" width="180" align="right" />

- 官网：[www.stabledge.cn](https://www.stabledge.cn)
- 微信：扫右侧二维码加好友
- 邮箱：[iout@live.com](mailto:iout@live.com)
- 问题和建议：[GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Star 趋势

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Star 趋势图" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## 致谢

StablEdge Me 站在这些项目的肩膀上：[Tauri](https://tauri.app)、[React](https://react.dev)、[FastAPI](https://fastapi.tiangolo.com)、[LanceDB](https://lancedb.com)、[Tantivy](https://github.com/quickwit-oss/tantivy)、[Model Context Protocol](https://modelcontextprotocol.io)、[FFmpeg](https://ffmpeg.org)、[Git for Windows](https://gitforwindows.org)。

---

© 2026 杭州外脑知能科技有限公司
