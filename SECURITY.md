# Security Policy / 安全问题报告

## Reporting a vulnerability / 报告漏洞

**Please do not open a public issue for security problems.**
**安全问题请不要开公开 Issue。**

Use one of these private channels / 请走下面任一私密渠道：

1. GitHub private vulnerability reporting: open the **Security** tab of this repository and click **Report a vulnerability**.
   在本仓库的 **Security** 页点 **Report a vulnerability**。
2. Email / 邮件：support@stabledge.com，标题以 `[security]` 开头。

Please include / 请尽量附上：

- the StablEdge Me version (Settings → About) and your OS version / 版本号（设置 → 关于）和系统版本；
- steps to reproduce, and what an attacker could gain / 复现步骤，以及攻击者能拿到什么；
- whether the issue is already public / 这个问题是否已经公开。

Do not include real API keys, passwords or personal data in the report. 报告里不要附真实的 API Key、密码或个人数据。

## What happens next / 处理流程

| Step / 步骤                        | Target time / 目标时间                                                   |
| ---------------------------------- | ------------------------------------------------------------------------ |
| Acknowledge your report / 确认收到 | within 3 working days / 3 个工作日内                                     |
| Initial assessment / 初步判断      | within 10 working days / 10 个工作日内                                   |
| Fix and release / 修复并发版       | depends on severity; we will keep you updated / 按严重程度，期间同步进展 |

We credit reporters in the release notes unless you ask us not to. 除非你不愿意，我们会在发版说明里致谢。

## Supported versions / 支持的版本

Only the latest release receives security fixes. Please update through the in-app updater or the [Releases](../../releases) page.
只有最新版本会收到安全修复，请通过应用内更新或 Releases 页面升级。

## Scope / 范围

In scope / 在范围内：the desktop client in this repository and the official builds published on this repository's Releases page.
本仓库的桌面客户端，以及本仓库 Releases 发布的官方构建。

Out of scope / 不在范围内：third-party model providers and their APIs; modified builds distributed by others.
第三方模型服务商及其 API；他人分发的修改版。
