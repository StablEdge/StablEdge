# Contributing to StablEdge Me / 参与贡献

Thanks for your interest! 感谢关注 StablEdge Me。

## StablEdge Me and StablEdge Team / Me 和 Team 的区别

|                  | StablEdge Me（this repository / 本仓库）                                                                                                                                                                     | StablEdge Team                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| What / 是什么    | Personal desktop agent. Runs on your machine and connects directly to the model APIs you configure. No account, no backend. 个人版桌面 Agent，在你自己的电脑上运行，直接连你配置的模型 API，不需要账号和后端 | Team edition with a backend: members, sharing, admin console, billing. 团队版，带后端：成员、协作分享、管理后台、计费 |
| License / 许可证 | **Fair Source: FSL-1.1-ALv2.** Each release becomes **Apache-2.0 two years** after it is published. 公平源码许可，每个版本发布满 2 年自动转为 Apache-2.0                                                     | **Source-available** under the StablEdge Team License. 源码可用（Team 协议）                                          |
| Where / 在哪     | `github.com/stabledge/stabledge`                                                                                                                                                                             | separate repository / 另一个仓库                                                                                      |

### What FSL allows / FSL 允许什么

You may use, copy, modify and redistribute StablEdge Me for any purpose **except a Competing Use** — offering it, or something substantially similar, to others as a commercial product or service. Internal use, non-commercial education and research, and professional services for licensees are explicitly allowed. Two years after each release, that release is also available under Apache-2.0 with no such restriction. See [LICENSE](LICENSE) for the exact terms.

你可以为任何目的使用、复制、修改、再分发 StablEdge Me，**唯一的例外是「竞争性使用」**：把它（或功能实质相同的东西）作为商业产品或服务提供给别人。内部使用、非商业的教学和研究、为被许可人提供专业服务都明确允许。每个版本发布满 2 年后，该版本同时按 Apache-2.0 提供，不再有这条限制。准确条款以 LICENSE 为准。

## Reporting bugs and requesting features / 报告问题和提需求

- Search [existing issues](../../issues) first. 先搜一下有没有人提过。
- Use the issue templates. 请用 Issue 模板填写。
- Security problems: see [SECURITY.md](SECURITY.md), do **not** open a public issue. 安全问题看 SECURITY.md，不要开公开 Issue。
- Never paste API keys, tokens or private conversations into an issue. Issue 里不要贴 API Key、令牌或私人对话内容。

## Pull requests / 提交代码

**We are not accepting pull requests yet.** Our Contributor License Agreement is being finalized. Until it is in place we cannot merge outside code. Issues, reproductions and design discussions are very welcome.

**目前暂不接受 PR。** 贡献者许可协议（CLA）还在定稿，生效前不能合并外部代码。欢迎提 Issue、复现步骤和设计讨论。

Once the CLA is live / CLA 生效以后：

1. Sign the CLA: on your first PR a bot will ask you to reply with a sign-off sentence. Companies sign the Corporate CLA separately via support@stabledge.com.
   首次提 PR 时，机器人会请你在 PR 里回复一句话完成签署。公司贡献请发邮件到 support@stabledge.com 另签单位版 CLA。
2. Keep a PR focused on one change. 一个 PR 只做一件事。
3. Run the local checks before pushing (they will be documented together with the source code). 推送前跑一遍本地检查（随源码一起公开）。
4. Commit messages: `feat|fix|chore|docs(scope): description`.
5. User-visible text goes through i18n; `zh-CN` is the base locale. 用户可见文案走 i18n，以 zh-CN 为基准。

Why a CLA: the CLA lets us use your contribution in both StablEdge Me and StablEdge Team, and in future license changes. You keep the copyright of your contribution.
为什么要签 CLA：这样我们才能把你的贡献同时用在 Me 和 Team 里，以及将来的许可证调整中。你仍然保留贡献的著作权。

### How changes land / 代码怎么合进来

This repository is published from our internal source tree. Accepted PRs are applied there first and appear here in the next sync commit, with you credited via `Co-authored-by`. The PR is then closed with a link to that commit.

本仓库由内部源码树同步发布。审过的 PR 会先合进内部源码，下一次同步时出现在这里，提交里用 `Co-authored-by` 保留你的署名，然后关闭原 PR 并附上对应提交链接。

## Building from source / 从源码编译

Build instructions will be added here once the source code is published.
源码公开后会在这里补上编译步骤。

## Trademarks / 商标

"StablEdge", "稳定岛" and the logos are trademarks and are **not** licensed under FSL or Apache-2.0. Modified builds may keep the StablEdge name and icon, as long as they are clearly marked "Modified from StablEdge Me — not an official build" and link back to this repository. See [TRADEMARKS.md](TRADEMARKS.md).

「StablEdge」「稳定岛」名称和 Logo 是商标，不随 FSL 或 Apache-2.0 授权。修改版可以继续用 StablEdge 的名字和图标，但要醒目写明「基于 StablEdge Me 修改，非官方版本」并链接回本仓库，详见 TRADEMARKS.md。
