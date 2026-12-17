<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: an AI agent that actually gets work done on your computer" width="880" />
</p>

<p align="center">
  Write code, fix bugs and run tests with your own models, and handle files, browsers and Office documents too. Big jobs go to a team of sub-agents, each working in parallel on its own branch.<br/>
  No account. Your data never passes through our servers.
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <a href="README.ja-JP.md">日本語</a> · <a href="README.ko-KR.md">한국어</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.fr-FR.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-en.png" alt="StablEdge Me main window" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>Website</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>Download</b></a> ·
  <a href="#get-started-in-three-steps">Get started</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

## Why StablEdge Me

**Your models, your machine.**
Connect OpenAI, Anthropic, DeepSeek, Qwen, Kimi and other providers, any OpenAI- or Anthropic-compatible API, or local models through Ollama, vLLM and LM Studio. The model core runs as a local process alongside the app and sends requests straight to the provider. API keys live in your system's credential store and never enter the model's context. Each key is only ever sent to the address it was saved for; if that address changes, you are asked first.

**Write code like you have an engineering team.**
The agent reads the whole repository before it starts: it changes code, runs builds and tests, reads the errors and keeps fixing until they pass. It has a built-in code editor and terminal; it can commit, branch and resolve conflicts in Git; each conversation can open its own worktree without touching your uncommitted changes. If GitHub Actions or GitLab CI fails, it reads the failure logs, fixes the problem and reruns. It can also work on remote servers over SSH. Put a rules file in your project and it codes to your team's conventions.

**And it doesn't stop at code.**
It also works with files, drives a browser, and edits Word, Excel and PowerPoint files directly. Every change is recorded per conversation and can be undone in whole or in part. Risky actions ask for your approval first.

**One agent, a whole team.**
Split a big job across sub-agents running in parallel. Researchers work read-only and write reports. Builders change code on their own isolated git branches, so they never overwrite each other, and their work is merged back into your workspace after review.

**It extends itself.**
Skills, plugins and MCP servers are all supported. The agent can write a new plugin or skill for you. Code changes only load after you approve them, and you can roll back to the previous version at any time.

**It remembers, and it finds things.**
A local knowledge base indexes your documents without uploading them. Long-term memory keeps your preferences and project conventions. Conversations are fully searchable and can run on a schedule.

**Away from your desk, too.**
Control your computer at home through IM channels.

**Know what you spend.**
Tokens and cost by day, model and conversation. Enter prices yourself, or let the agent fill them in from the provider's official price list.

## Demos

**First launch: connect a model and start chatting**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Connecting a model on first launch" width="880" /></p>

**Sub-agents change code in parallel on their own branches, merged after review**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sub-agents working in parallel" width="880" /></p>

**Turn a folder of invoice PDFs into an Excel summary with one sentence**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Invoices summarized into Excel" width="880" /></p>

**In plugin-creation mode, the agent writes itself a plugin, loaded only after you approve**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="The agent writing a plugin" width="880" /></p>

**The agent drives a browser to look things up for you**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="The agent driving a browser" width="880" /></p>

## A quick look

|                                                                                                                                       |                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="Parallel sub-agents" /> **Parallel sub-agents**: separate branches, merged after review  | <img src="docs/images/agent-office-en.png" alt="Agent editing Excel" /> **Office editing**: changes made right in the spreadsheet, cell by cell |
| <img src="docs/images/providers-en.png" alt="Models and providers" /> **Models and providers**: guided setup, keys go to the keychain | <img src="docs/images/usage-en.png" alt="Usage and cost" /> **Usage and cost**: by day, model and conversation                                  |

## Features

**Agent**

- Multiple conversations and project workspaces; conversations can message each other to collaborate
- Sub-agents for research, quick lookups and hands-on code changes, running in the background in parallel and reporting back automatically
- Scheduled tasks that start a conversation at a set time
- Long-term memory for personal preferences, project conventions and lessons learned

**Coding**

- Read the whole repository, change code, run builds and tests, and keep fixing until the errors are gone
- Built-in code editor and terminal (PowerShell, CMD, bash); long jobs run in the background and notify you when done
- Git: commits, branches and conflict resolution; each conversation can open its own worktree
- Sub-agents change code on their own branches; review the diff, then merge back into your workspace
- CI: check the status and failure logs of GitHub Actions and GitLab CI, then rerun after fixing
- SSH remote projects: read and write files and run commands on a server
- Project rules file: code follows your conventions; secrets for commands come from environment variables and never enter the conversation

**Working on your computer**

- Files: read, write and search, with undo
- Browser: the agent has its own background browser and can also work on the page you are viewing
- Office: read and edit Word, Excel and PowerPoint files directly, with version snapshots

**Models**

- Local: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Cloud: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, plus any OpenAI- or Anthropic-compatible API (including gateways such as New API)

- Usage and cost tracking with input, output, cache and reasoning priced separately

**Extensions**

- Skills: built-in skills for Word, Excel, PowerPoint, PDF, writing skills, writing plugins and making themes; install more from a URL, GitHub or a zip file
- Plugins, which can have their own UI and windows
- MCP: connect any MCP server
- Themes: build your own theme pack

**Interface**

- 15 UI languages
- Multiple windows, light and dark themes

## Get started in three steps

1. **Install**: download the package for your platform from [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Connect a model**: in the first-run wizard, pick a provider, paste your API key, run the test and choose a default model. Local models don't need a key.
3. **Give it a job**, for example:
   - "Find out why this project won't build, fix it, and explain what you changed."
   - "Summarize the invoice PDFs in this folder into one Excel file, one sheet per month."
   - "Research the pricing of these three competitors and write a one-page comparison with sources."

## Don't want to set up models yourself? Try StablEdge

StablEdge is the edition we run for you, **available to both businesses and individuals**. Sign up and start working: models are already connected and billed by usage, so there are no providers to pick and no API keys to manage. It also has team features: assign tasks to AI workers, review them on a board, collaborate with colleagues and share a knowledge base. Companies can deploy it privately, too.

<p>
  <a href="https://www.stabledge.com/download/"><b>Download StablEdge</b></a> ·
  <a href="https://www.stabledge.com/product/">See what it can do</a> ·
  <a href="https://www.stabledge.com/pricing/">Pricing</a>
</p>

## Platforms

| Platform                     | Package                       | Available from       |
| ---------------------------- | ----------------------------- | -------------------- |
| Windows 10 / 11 (x64)        | `.exe`                        | 0.4.6                |
| Linux (x64)                  | `.deb`, `.rpm`                | 0.4.6                |
| macOS (Apple silicon, Intel) | `.dmg`                        | added to 0.4.6 later |
| Terminal-only (TUI)          | files with `-tui` in the name | a later release      |

The desktop app checks for updates automatically, and every update is signature-verified. Me keeps its data directory and keychain entries separate from StablEdge Team, so both can be installed on the same computer.

## How it works

```mermaid
flowchart LR
  UI["UI<br/>React"] <--> Host["Host<br/>Rust · Tauri"]
  Host <--> Agent["Agent engine<br/>Python"]
  Agent --> Core["Model core<br/>local process · mh/"]
  Core --> P1["Cloud providers"]
  Core --> P2["Local models"]
  Host --- KC[("System keychain")]
  Host --- FS[("Files · terminal · browser")]
```

- **Host (Rust)**: every file, terminal and network operation goes through it. It validates paths, protects the app's own directories, gates risky actions behind your approval and handles the keychain. The agent cannot bypass it.
- **Agent engine (Python)**: conversations, tool calls, sub-agents, memory and the knowledge base.
- **Model core (`mh/`)**: one interface over all providers, plus usage and cost for every call. It runs only on your machine; the host hands it the API keys, and the agent never sees them.

## Privacy and network access

Me needs no account. Your conversations, files, knowledge base and API keys stay on your computer.

Me only connects to:

| Where                                      | When                                                                                                                                                                                                                                                                                                                                     | What is sent                                                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| The model providers you configure          | Every model call                                                                                                                                                                                                                                                                                                                         | That request, sent directly to the provider                                                                                            |
| `github.com` and GitHub's download servers | Update checks and downloads                                                                                                                                                                                                                                                                                                              | Nothing about you; it only downloads the update manifest, the update notice and the signed installer                                   |
| `stabledge.cn`                             | Update checks and downloads; mirror for mainland China, used only when GitHub cannot be reached                                                                                                                                                                                                                                          | Same as github.com: nothing about you; it only downloads the update manifest, the update notice and the signed installer               |
| `stats.stabledge.com`                      | Not in 0.4.6. From the next version: at most once a day                                                                                                                                                                                                                                                                                  | Anonymous usage statistics, see below                                                                                                  |
| `stats.stabledge.com`                      | Not in 0.4.6. From the next version: only when you submit feedback                                                                                                                                                                                                                                                                       | The feedback you write, see [PRIVACY.md](PRIVACY.md#feedback-window-notice)                                                            |
| `relay.stabledge.com`                      | Not live yet in 0.4.6 (phones can only pair on the same local network until it is; no upgrade needed once it goes live). Only after you pair a phone: while pairing, or while a paired phone is connected (the app then keeps one control connection open). The phone feature is on by default; nothing connects until you pair a phone. | Messages between your phone and your computer, through an encrypted relay that keeps no data                                           |
| Your local network (incoming)              | After you pair a phone, while the phone feature is on                                                                                                                                                                                                                                                                                    | The app listens on a TLS port that only paired phones can use, and sends your computer name and your conversations to the paired phone |

If any of these services is unreachable (offline, isolated network), Me keeps working and does not show errors. To stop all phone connections, turn off "Allow phone connections" in the "StablEdge for phone" panel. This disconnects every phone at once and stops listening on the local network.

Features such as web search, third-party skills, chat channels and plugins with local models connect to their own addresses only when you use them. The full list is in [PRIVACY.md](PRIVACY.md).

### Anonymous usage statistics

**StablEdge Me 0.4.6 does not send usage statistics and has no feedback window. Both arrive in the next version.**

From the next version, the app sends at most one anonymous ping per day. **It is on by default and cannot be turned off in Settings**; builds you compile yourself send it too. It contains only: a random installation ID, product, build line, version, operating system type, processor architecture, package source, whether this is the first launch, and the previous version right after an upgrade. The server derives the country or region from the network address and then discards the address.

**No personal data**: no accounts, e-mail addresses, phone numbers, device IDs, computer or user names, hardware identifiers, files, paths, conversations or anything you type.

Protocol field names and examples, retention, and how the servers inside and outside China handle the data: see [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Roadmap

- [x] Windows and Linux desktop app (0.4.6)
- [ ] macOS desktop app (added to 0.4.6)
- [ ] Speech-to-text, image and video generation with your own providers (0.4.7)
- [ ] Command-line tool `seme`
- [ ] Terminal-only TUI
- [ ] Mobile companion app (pairing and phone connections are already built into the desktop app and on by default; the phone app is not publicly released yet)

Missing something? Tell us in an [issue](https://github.com/stabledge/stabledge/issues).

## FAQ

**Is this open source?**
It is [Fair Source](https://fair.io): the source is fully public and you can use, modify and redistribute it freely, as long as you don't use it to build a competing commercial product or service. Two years after each release, that release automatically becomes Apache-2.0, a standard open-source license.

**Can I use it at work? Does it cost anything?**
Yes, and it's free. Internal use within a company is explicitly allowed by the license.

**Do I need an account?**
No. Me has no accounts; install it, connect a model, and go.

**Can it run fully offline?**
With local models (Ollama, vLLM and so on), conversations don't need the internet. Only update checks need the internet; 0.4.6 sends no usage statistics, and from the next version they are also sent when you are online.

**Are my API keys safe?**
Keys are stored in your operating system's credential store, never in config files, and never enter the model's context. Each key is only sent to the address you confirmed when you saved it. This is not a hard boundary: programs running as your user, including commands the agent runs, could in principle read the credential store. When you use Me over SSH or WinRM, keys fall back to plain-text files; see [PRIVACY.md](PRIVACY.md).

**Can I install it alongside StablEdge Team?**
Yes. Their data is kept completely separate.

## License

StablEdge Me is licensed under the [Functional Source License 1.1, ALv2 Future License](LICENSE).

- You may use, copy, modify and redistribute it for any purpose **except a Competing Use**: offering it, or something substantially similar, to others as a commercial product or service.
- Personal use, internal use within your company, non-commercial education and research, and professional services for licensees are explicitly allowed.
- **Two years after each release, that release is also available under [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, without the restriction above.

Third-party files in this repository (such as FFmpeg, fonts, icons and modified third-party code) are under their own licenses. FSL does not apply to them, and they do not change to Apache-2.0. See [NOTICE](NOTICE) for the list.

"StablEdge", "StablEdge Me", "稳定岛" and the logos are trademarks and are not covered by these licenses. Modified builds may keep the StablEdge name and icon if the About page, the download or store page and the release notes say "Modified from StablEdge Me — not an official build", name who made the changes and link back to this repository, and if the build never calls itself official. See [TRADEMARKS.md](TRADEMARKS.md) for the full conditions.

## Contributing

Issues, reproductions and design discussions are welcome. **Pull requests are not accepted yet**; they will open once our Contributor License Agreement (CLA) is live. See [CONTRIBUTING.md](CONTRIBUTING.md).

To report a security issue, follow [SECURITY.md](SECURITY.md). Please do not open a public issue.

## Contact

<img src="docs/images/wechat-qr.png" alt="WeChat QR code" width="180" align="right" />

- Website: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: scan the QR code on the right
- Email: [iout@live.com](mailto:iout@live.com)
- Bugs and ideas: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Star history

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Star history chart" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Acknowledgements

StablEdge Me stands on the shoulders of [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), the [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org) and [Git for Windows](https://gitforwindows.org).

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
