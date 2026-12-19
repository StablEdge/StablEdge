<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: an AI Agent that actually gets work done on your computer" width="880" />
</p>

<p align="center">
  StablEdge Me is an AI assistant that runs on your computer. Connect your own models and let it edit code, run tests, operate the browser, or organize Word, Excel and PowerPoint files; big tasks can be split among sub-Agents to run in parallel.<br/>
  No StablEdge account needed. Model requests go straight from your computer to the provider or local model you choose.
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
Connect OpenAI, Anthropic, DeepSeek, Qwen, Kimi and other providers, any OpenAI- or Anthropic-compatible API, or local Ollama, vLLM and LM Studio. The model core starts as a local process alongside the app and sends requests straight to the provider. API Keys live by default in your system's credential store and never enter the model's context; each API Key is only sent to the address you saved it for, and if the address changes, you are asked first.

**Write code like you have an engineering team.**
The Agent reads the whole repository before it starts: it changes code, runs builds and tests, reads errors and keeps fixing until they pass. Built-in code editor and terminal; it handles Git commits, branches and conflict resolution; each conversation can open its own worktree without touching your current changes. If GitHub Actions or GitLab CI goes down, it reads the failure logs, fixes the problem and reruns. It can also work on remote servers over SSH. Put a rules file in the project and it writes code to your team's conventions.

**More than code.**
It also handles files, browsers, Word, Excel and PowerPoint directly. Every change is recorded per conversation and can be undone whole or in part. Risky actions ask for your approval first.

**One Agent, a whole team.**
Split big jobs across sub-Agents running in parallel: research Agents are read-only and write reports; hands-on Agents change code on their own independent git branches without overwriting each other, and merge back into your workspace after review.

**It extends itself.**
Supports Skill, plugins and MCP servers. The Agent can write a new plugin or Skill for you. Code changes load only after you approve them, and you can roll back to the previous version at any time.

**It remembers, and it finds things.**
A local knowledge base indexes your documents without uploading them. Long-term memory keeps your preferences and project conventions. Conversations are fully searchable and can also run on a schedule.

**Works away from your desk too.**
Control your computer at home through IM channels.

**See what you spend.**
Tokens and cost by day, model and conversation. Enter prices yourself, or let the Agent fill them in from the provider's official price list.

## Demos

**First launch: connect a model and start chatting**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Connect a model on first launch" width="880" /></p>

**Sub-Agents change code in parallel on their own branches, merged after review**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sub-Agents changing code in parallel" width="880" /></p>

**Summarize invoice PDFs into Excel with one sentence**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Invoice summary into Excel" width="880" /></p>

**Turn on plugin creation mode: the Agent writes itself a plugin, loaded only after you approve**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="The Agent writing a plugin" width="880" /></p>

**The Agent drives a browser to look things up for you**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="The Agent driving a browser" width="880" /></p>

## A quick look

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="Parallel sub-Agents" /> **Parallel sub-Agents**: own branches, merged after review | <img src="docs/images/agent-office-en.png" alt="The Agent editing Excel" /> **Editing Office documents**: edit right in the spreadsheet, cell by cell |
| <img src="docs/images/providers-en.png" alt="Models and providers" /> **Models and providers**: guided setup, API Keys go to the keychain | <img src="docs/images/usage-en.png" alt="Usage and cost" /> **Usage and cost**: by day, model and conversation |

## Features

**Agent**

- Multiple conversations and project workspaces; conversations can message each other to collaborate
- Sub-Agents: roles for research, quick lookups and hands-on code changes, running in parallel in the background and sending back results automatically
- Scheduled tasks: start a conversation automatically at the set time
- Long-term memory: personal preferences, project conventions and lessons learned saved in layers

**Coding**

- Read the whole repository, change code, run builds and tests, read errors and keep fixing
- Built-in code editor and terminal (PowerShell, CMD, bash); long jobs run in the background and notify you when done
- Git: commits, branches and conflict resolution; each conversation can open an independent worktree
- Sub-Agents each change code on their own branch; review the diff then merge back into your workspace
- CI: view the status and failure logs of GitHub Actions and GitLab CI, then rerun after fixing
- SSH remote projects: read and write files and run commands on the server
- Project rules file: code follows your conventions; secrets for commands come from environment variables and never enter the conversation

**Working on your computer**

- Files: read, write and search, with undo
- Browser: the Agent has its own background browser and can also work with the page you are viewing
- Office: read and edit Word, Excel and PowerPoint directly, with version snapshots

**Models**

- Local: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Cloud: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, plus any OpenAI- or Anthropic-compatible API (including gateways such as New API)

- Usage and cost statistics, with input, output, cache, reasoning and other dimensions priced separately

**Extensions**

- Skill: built-in Skill for Word, Excel, PowerPoint, PDF, writing Skill, writing plugins, making themes and more; install more from a URL, GitHub or an archive
- Plugins: can have their own UI and windows
- MCP: connect any MCP server
- Themes: build your own theme pack

**Interface**

- 15 UI languages
- Multiple windows, light and dark themes

## Get started in three steps

1. **Download and install**: go to [Releases](https://github.com/stabledge/stabledge/releases/latest) and download the package for your platform.
2. **Connect a model**: in the first-run wizard, pick a provider, paste your API Key, run the test and choose a default model. For local models, you can leave the Key blank when the local service has no authentication enabled. The Windows version may currently fail to connect to local services; Linux and macOS versions don't have this problem.
3. **Give it a job**, for example:
   - "Find out why this project won't build, fix it, and explain clearly what you changed."
   - "Summarize the invoice PDFs in this folder into one Excel file, one sheet per month."
   - "Research the pricing of these three competitors and write a one-page comparison with sources."

## Company team? Try the official StablEdge edition

The official StablEdge edition is run by us and is **only for business customers, not open to individuals**. After a company signs up, its members can log in and start using it: we connect the models and the company settles billing in one place, so no one has to find a provider or apply for an API Key themselves. It also has team features: assign tasks to AI employees, review on a board, collaborate with colleagues, share a knowledge base, and an admin console. Private deployment is planned; contact us if you need it.

<p>
  <a href="https://www.stabledge.com/product/"><b>Learn about the official edition</b></a> ·
  <a href="https://www.stabledge.com/download/">Download</a> ·
  <a href="mailto:support@stabledge.com">Contact us to sign up</a>
</p>

## Supported platforms

| Platform | Desktop app | Terminal (TUI) |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11 (x64) | `.exe` | files with `-tui` in the name, packaged as `.zip` |
| Linux (x64) | `.deb`, `.rpm` | files with `-tui` in the name, as `.deb` and `.rpm` |
| macOS 12+ (Apple silicon, Intel) | `.pkg` | not released yet |

- The desktop app checks for updates automatically, and every update package is signature-verified. The terminal version doesn't update automatically yet; to upgrade, download the new version.
- On Linux you can only install one of the desktop app and the terminal version. Install with `sudo apt install ./<file>.deb` or `sudo dnf install ./<file>.rpm`; dependencies are installed automatically.
- The Windows installer is still the 0.4.6 launch release; the Linux and macOS packages are newer and include a few extra fixes, see the [release notes](https://github.com/stabledge/stabledge/releases/tag/v0.4.6).
- Me keeps its data directory and keychain entries separate from StablEdge Team, so both can be installed on the same computer.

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

- **Host (Rust)**: every file, terminal and network operation goes through it. It validates paths, protects the app's own directories, gates risky actions behind your approval and handles keychain access; the Agent cannot bypass it.
- **Agent engine (Python)**: conversations, tool calls, sub-Agents, memory and the knowledge base.
- **Model core (`mh/`)**: unifies the interfaces of all providers and calculates usage and cost for each call. It runs only on your computer, and the Host hands it the API Key so the Agent never sees it.

## Privacy and network access

Me needs no account. Your conversations, files, knowledge base and API Keys stay on your computer.

Me only connects to these places:

| Where | When | What is sent |
| --- | --- | --- |
| The model providers you configure | Every model call | That request, sent straight to the provider |
| `github.com` (and GitHub's download servers) | Update checks and downloads | Nothing about you; it only downloads the update manifest, the update notice and the signed installer |
| `stabledge.cn` | Update checks and downloads; domestic backup address, used only when GitHub cannot be reached | Same as github.com: nothing about you; it only downloads the update manifest, the update notice and the signed installer |
| `stats.stabledge.com` | Not connected in 0.4.6; from the next version, at most once a day | Anonymous usage statistics, see below |
| `stats.stabledge.com` | Not connected in 0.4.6; from the next version, only when you submit feedback | The feedback you write, see [PRIVACY.md](PRIVACY.md#feedback-window-notice) |
| `relay.stabledge.com` | Not live yet in 0.4.6 (until then phones can only pair on the same local network; no upgrade needed once it goes live). Only connects after you pair a phone: while pairing, or while a paired phone is connected (it then keeps one control connection). The phone feature is on by default; it won't connect if you have never paired a phone. | Messages between your phone and computer, through an encrypted relay that keeps no data |
| Your local network (incoming) | After you pair a phone, as long as the phone feature is on | Listens on the local network on a TLS port only paired phones can use; sends your computer name and conversation content to paired phones |

If these services can't be reached (offline, isolated network), Me works as usual and displays no error. To cut off all phone connections, turn off "Allow phone connections" in the "StablEdge for phone" panel; this disconnects all phones immediately and stops listening on the local network port.

Features such as web search, third-party Skills, chat channels and plugins with local models only connect to their own addresses when you use them. The full list is in [PRIVACY.md](PRIVACY.md).

### Anonymous usage statistics

**0.4.6 does not send usage statistics and has no feedback window; both arrive in the next version.**

From the next version, the app sends anonymous statistics at most once a day, **on by default and impossible to turn off in settings**; builds compiled from source send them too. It contains only: a random installation ID, product form, build line, version number, operating system type, processor architecture, package source, whether this is the first launch, and the version number before an upgrade; the server derives the country or region from the network address and then discards the network address.

**No personal information included**: no accounts, email addresses, phone numbers, device IDs, computer or user names, hardware information, files, paths, conversations or anything you type.

For protocol field names and examples, retention periods and how servers inside and outside China handle the data, see [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Roadmap

- [x] Windows and Linux desktop apps and terminal version (0.4.6)
- [x] macOS desktop app (0.4.6)
- [ ] macOS terminal version
- [ ] Speech-to-text, image and video generation with your own providers (0.4.7)
- [ ] Separate command-line tool (not the same as the terminal version)
- [ ] Mobile companion app (the desktop app can already pair and connect phones, on by default; the phone app is not publicly released yet)

Want a feature? Open an [Issue](https://github.com/stabledge/stabledge/issues) and tell us.

## FAQ

**Is this open-source software?**
It is [Fair Source](https://fair.io): the source is fully public, and you can freely use, modify and redistribute it, just not use it for a commercial product or service that competes with us. Two years after each version is released, that version automatically becomes Apache-2.0, which is a standard open-source license.

**Can I use it at work? Does it cost anything?**
Yes, and it's free. Internal use within a company is explicitly allowed by the license.

**Do I have to sign up for an account?**
No. Me has no account system; install it, connect a model, and you can use it.

**Can it run fully offline?**
With local models (Ollama, vLLM, etc.), conversations don't need the internet. Only update checks need the internet; 0.4.6 does not send usage statistics, and from the next version statistics are also sent when online.

**Are API Keys safe?**
Keys are stored by default in your operating system's credential store, never written to config files, and never enter the model's context. Each Key is only sent to the address you confirmed when you saved it. But this is not hard isolation: programs running on your computer as you, including commands the Agent runs, can in theory read it. If the Linux terminal version (including headless mode) cannot find an available keychain, or if the Windows logon session has no credential set (for example, some SSH or WinRM sessions), Keys are stored instead in an unencrypted local file; the terminal version will notify you; see [PRIVACY.md](PRIVACY.md).

**Can I install it on the same computer as Team?**
Yes. The two keep their data completely separate.

## License

StablEdge Me is licensed under the [Functional Source License 1.1, ALv2 Future License](LICENSE).

- You can use, copy, modify and redistribute it for any purpose, **the only exception is a Competing Use**: providing it, or something substantially similar, to others as a commercial product or service.
- Personal use, internal use within a company, non-commercial teaching and research, and professional services for licensees are all explicitly allowed.
- **Two years after each version is released, that version is also available under [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, with the restriction above no longer applying.

Third-party files in the repository (such as FFmpeg, fonts, icons and modified third-party code) are licensed under their own licenses, not covered by FSL, and do not change to Apache-2.0 either; see [NOTICE](NOTICE) for the list.

"StablEdge", "StablEdge Me" and "稳定岛" names and logos are trademarks and are not covered by the licenses above. Modified builds can keep using the StablEdge name and icon on the condition that the About page, download or store page, and release notes state "Modified from StablEdge Me — not an official build", name who made the changes, link back to this repository, and do not claim to be an official version. See [TRADEMARKS.md](TRADEMARKS.md) for the full conditions.

## Contributing

Issues, reproduction steps and design discussions are welcome. **We don't accept PRs yet**: they will open once the Contributor License Agreement (CLA) takes effect. See [CONTRIBUTING.md](CONTRIBUTING.md).

If you find a security issue, report it privately as described in [SECURITY.md](SECURITY.md); please don't open a public Issue.

## Contact us

<img src="docs/images/wechat-qr.png" alt="WeChat QR code" width="180" align="right" />

- Website: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: scan the QR code on the right to add us
- Email: [iout@live.com](mailto:iout@live.com)
- Questions and suggestions: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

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

StablEdge Me stands on the shoulders of these projects: [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org), [Git for Windows](https://gitforwindows.org).

---

© 2026 杭州外脑知能科技有限公司
