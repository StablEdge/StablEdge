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
3. Run the local checks before pushing; see [Local checks](#local-checks--本地检查) below. 推送前跑一遍本地检查，见下文「本地检查」。
4. Commit messages: `feat|fix|chore|docs(scope): description`.
5. User-visible text goes through i18n; `zh-CN` is the base locale. 用户可见文案走 i18n，以 zh-CN 为基准。

Why a CLA: the CLA lets us use your contribution in both StablEdge Me and StablEdge Team, and in future license changes. You keep the copyright of your contribution.
为什么要签 CLA：这样我们才能把你的贡献同时用在 Me 和 Team 里，以及将来的许可证调整中。你仍然保留贡献的著作权。

### How changes land / 代码怎么合进来

This repository is published from our internal source tree. Accepted PRs are applied there first and appear here in the next sync commit, with you credited via `Co-authored-by`. The PR is then closed with a link to that commit.

本仓库由内部源码树同步发布。审过的 PR 会先合进内部源码，下一次同步时出现在这里，提交里用 `Co-authored-by` 保留你的署名，然后关闭原 PR 并附上对应提交链接。

## Building from source / 从源码编译

### Scope / 适用范围

The 0.4.6 source can be built on **Windows x64** only; the output is an NSIS installer, and `build-me` exits on other systems. Building on Linux will be possible in 0.4.7, when the Linux adaptation code is published. Build instructions for macOS are not available yet (0.4.7).

0.4.6 的公开源码只支持在 **Windows x64** 上编译，产物是 NSIS 安装包，`build-me` 在其他系统上会直接退出。Linux 从源码编译随 0.4.7 公开 Linux 适配代码后提供；macOS 的编译说明目前没有（0.4.7 补）。

### 1. Tools / 工具

| Tool / 工具                    | Requirement / 要求                                                                           | Used for the 0.4.6 release / 0.4.6 正式包所用版本 |
| ------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Rust                           | stable, `x86_64-pc-windows-msvc` (no pinned toolchain file) / 无固定 toolchain 文件          | 1.94.1                                            |
| Visual Studio 2022 Build Tools | "Desktop development with C++" (MSVC + Windows SDK) / 勾选「使用 C++ 的桌面开发」            | —                                                 |
| Node.js + npm                  | 22 LTS                                                                                       | Node 22.23.0, npm 10.9.8                          |
| Python                         | **3.12** with pip, callable as `python` on `PATH` / 带 pip，在 PATH 上能直接用 `python` 调到 | 3.12.10                                           |
| Git                            | Any recent version, to clone the repository / 克隆仓库用，版本不限                           | —                                                 |
| WebView2 Runtime               | Usually already installed on Windows 10/11 / Win10/11 一般已自带                             | —                                                 |
| Network / 网络                 | Needs access to npm and PyPI during the build (see below) / 编译时要访问 npm 和 PyPI（见下） | —                                                 |

Python must be 3.12: the dependency locks of the model component (`mh/requirements/win_amd64.lock.txt`) and of the sidecar are pinned for 3.12; other versions are untested. NSIS does not need to be installed; Tauri downloads it.

Python 必须是 3.12：模型组件的依赖锁（`mh/requirements/win_amd64.lock.txt`）和 sidecar 的依赖都按 3.12 定，用别的版本没测过。NSIS 不用另装，Tauri 会自动下载。

**What the build downloads / 编译时会联网下载什么**

- `npm ci` installs the npm dependencies, and its `postinstall` step also runs `npm ci` for `office-worker/` and `src-tauri/resources/skill-runtime/`. / `npm ci` 装 npm 依赖，它的 `postinstall` 还会给 `office-worker/` 和 `src-tauri/resources/skill-runtime/` 各跑一次 `npm ci`。
- `build-me` downloads from PyPI: the build tools for the model component, the sidecar build dependencies, and the Python packages of the built-in skills, which it installs into the bundled Python. / `build-me` 会从 PyPI 下载：模型组件的构建工具、sidecar 的构建依赖，以及内置技能要用的 Python 包（装进随包的 Python）。
- Rust crates come from crates.io; Tauri downloads NSIS. / Rust crate 从 crates.io 下载；Tauri 会下载 NSIS。

### Model component (`mh/`) / 模型组件（`mh/`）

`mh/` holds the source of the model component (StablEdge MH 0.4.6.post1, source commit `98084867`). It is licensed under FSL-1.1-ALv2 like the rest of the repository; see `mh/LICENSE` and `mh/NOTICE`. You do not build it by hand: `build-me` runs `pip wheel` on `mh/` and checks the result against `scripts/me-mh-pin.json`. The wheel is not attached to the GitHub Release.

`mh/` 是模型组件的源码（StablEdge MH 0.4.6.post1，源码提交 `98084867`），和仓库其余部分一样按 FSL-1.1-ALv2 授权，见 `mh/LICENSE`、`mh/NOTICE`。不用手工编它：`build-me` 会对 `mh/` 跑 `pip wheel`，并按 `scripts/me-mh-pin.json` 核对结果。这个 wheel 不挂在 GitHub Release 上。

### 2. Bundled portable runtimes / 随包的便携运行时

The installer ships portable Python, Node and Git so the app does not depend on what is installed on the user's system. They are too large for git, so put them under `src-tauri/resources/` yourself before building. **There is no download script yet (0.4.7).** (`--resources-from` only copies them from another local checkout that already has them.)

安装包里带了便携的 Python、Node 和 Git，装上后不依赖用户系统里有没有这些工具。它们体量大，不进 git，编译前要自己放到 `src-tauri/resources/` 下。**目前没有自动下载脚本（0.4.7 补）。**（`--resources-from` 只用于从本机另一个已经放好的 checkout 复制。）

| Directory / 目录              | What to put there / 放什么                                                                                                                                                                                                                                                                                                       | Check / 检查                                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `src-tauri/resources/python/` | A **full** CPython 3.12 for Windows install (not the embeddable zip, which has no pip). Then run `resources\python\python.exe -m pip install python-pptx python-docx openpyxl pypdf pdfplumber pypdfium2`. / **完整版** CPython 3.12 Windows 安装目录（不能用没有 pip 的 embeddable zip），装好后用上面的命令装 Office 和 PDF 库 | `python.exe` and `Scripts\pip.exe` exist; no `python312._pth` / 有 `python.exe` 和 `Scripts\pip.exe`，没有 `python312._pth` |
| `src-tauri/resources/node/`   | Contents of the official `node-v22.x-win-x64.zip` / 官方 zip 解压后的内容                                                                                                                                                                                                                                                        | `node.exe`, `npm.cmd`, `npx.cmd`, `node_modules/npm/`                                                                       |
| `src-tauri/resources/git/`    | Contents of git-for-windows `MinGit-<version>-64-bit.zip` / 解压后的内容                                                                                                                                                                                                                                                         | `cmd/git.exe`                                                                                                               |

- Step-by-step notes are in `src-tauri/resources/{python,node,git}/README.md`; keep those files. / 详细步骤见各目录里的 `README.md`，不要覆盖它们。
- Versions used for the 0.4.6 release / 0.4.6 正式包所用版本：Python 3.12.10, Node 22.23.0, MinGit 2.54.0.windows.1; python-pptx 1.0.2, python-docx 1.2.0, openpyxl 3.1.5, pypdf 6.21.4, pdfplumber 0.11.10, pypdfium2 5.14.0.
- `build-me` only checks that `resources/python/python.exe` exists. Without Node or Git the build still succeeds, but the app falls back to the system's node and git, and the related features stop working if those are missing. / `build-me` 只检查 `resources/python/python.exe`。缺 Node 或 Git 也能编出来，但应用会改用系统里的 node 和 git，系统里也没有时相应功能不可用。

### 3. Build (unsigned) / 编译（不签名）

In the repository root / 在仓库根目录：

```powershell
npm ci
node scripts/build-me.mjs --no-sign
```

`build-me` runs the static checks and a set of Rust tests (slow), checks the portable runtimes, builds the model component from `mh/` and verifies it against `scripts/me-mh-pin.json`, builds the sidecar (`python build.py`, which creates its own venv in `python/build_venv/` and installs PyInstaller and the other build dependencies), and finally runs `tauri build`.

`build-me` 依次做：静态检查和几组 Rust 测试（较慢）→ 检查便携运行时 → 用 `mh/` 编出模型组件并按 `scripts/me-mh-pin.json` 核对 → 编 sidecar（`python build.py` 会在 `python/build_venv/` 自建 venv，装好 PyInstaller 等依赖，不用手工装）→ `tauri build`。

- **Output / 产物**：`dist-me\StablEdge Me_<version>_x64-setup.exe`. Uncompressed by default (about 550 MB); add `--compress` for a release-size installer (about 220 MB). Rust builds into `src-tauri\target-me\` (override with `STABLEDGE_ME_TARGET_DIR`). / 默认不压缩，约 550 MB；加 `--compress` 和正式包一样，约 220 MB。Rust 编译目录默认 `src-tauri\target-me\`，可用 `STABLEDGE_ME_TARGET_DIR` 改。
- `--no-sign` needs no certificate or key. The installer has no code signature and no update signature, so SmartScreen will warn — that is expected. / 不需要任何证书或私钥；编出的包没有代码签名和更新签名，SmartScreen 会提示，这是正常的。
- A self-built app still uses the official update feed and key, so it will offer to update to the official signed release. / 自己编的包仍用官方的更新地址和公钥，有新版时会提示升级到官方签名的版本。
- A first build takes about 1–1.5 hours on a typical laptop, mostly Rust. Use a short path without spaces or non-ASCII characters (from experience, not formally tested). / 全新编一次在普通笔记本上约 1～1.5 小时，主要花在 Rust 上。建议放在短路径下，路径不要有空格或中文（经验，没专门测过）。

If the build fails, please open an issue with the full `build-me` output. / 编译出错请开 issue，附上 `build-me` 的完整输出。

## Local checks / 本地检查

Run these in the repository root after `npm ci` / 在仓库根目录 `npm ci` 之后跑：

| Command / 命令                                                                          | What it checks / 查什么                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check:me`                                                                      | Quick Me checks: strip list, model component bundle and pin, flavor configs, broker calls, terminal client e2e, Me flavor scan. / Me 快检：剥离清单、模型组件打包和 pin、各形态配置、代理调用、终端版端到端、Me 形态扫描。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `npm run check:me:full`                                                                 | The same, with the full Me flavor scan. / 同上，Me 形态扫描跑全量。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `node scripts/me-export-build-gate.mjs <tree> --deps-from <checkout>`                   | Checks that a source tree compiles, in five steps: `tsc --noEmit` and `vite build` (Me flavor), `cargo check --features me`, `python -c "import app.main"`, and `scopes` (the command-permission coverage check used before release). Add `--only tsc,vite,cargo,python,scopes` to run some steps. `<checkout>` is a checkout with dependencies installed; missing dependency folders are linked from it and removed afterwards. / 检查一棵源码树能不能编过，共五项：Me 档的 `tsc --noEmit` 和 `vite build`、`cargo check --features me`、`python -c "import app.main"`，以及 `scopes`（出包前的命令权限覆盖检查）；加 `--only` 可以只跑其中几项。`<checkout>` 是装好依赖的源码目录，缺的依赖目录从这里链接过来，跑完拆掉。 |
| `node scripts/me-export-build-gate.mjs <tree> --only build --resources-from <checkout>` | Clean build from scratch (takes about an hour): runs `npm ci` in the tree, then `build-me.mjs --no-sign`, building MH from `mh/`. `<checkout>` provides the portable runtimes (Python, Node, Git), which are not stored in the repository. This step only runs when named with `--only`, and cannot be combined with `--deps-from`. / 从零干净出包（一小时上下）：在源码树里 `npm ci`，再跑 `build-me.mjs --no-sign`，MH 从 `mh/` 编出。便携运行时（Python、Node、Git）不在仓库里，由 `--resources-from` 指向的目录提供。这一项只在 `--only build` 点名时才跑，不能和 `--deps-from` 一起用。                                                                                                                                |

`--deps-from` points to a checkout that already has `node_modules` and the bundled runtimes; the script links them in and removes the links afterwards. To check this repository itself, point both arguments at it. / `--deps-from` 指向一个已经装好 `node_modules` 和随包运行时的 checkout，脚本会把它们链接进来，跑完再拆掉链接。检查本仓库自己时，两个参数都指向本仓库即可。

There is no CI in this repository yet (0.4.7). / 本仓库暂时没有 CI（0.4.7 补）。

## Trademarks / 商标

"StablEdge", "StablEdge Me", "稳定岛" and the logos are trademarks and are **not** licensed under FSL or Apache-2.0. Modified builds may keep the StablEdge name and icon if the About page, the download or store page and the release notes clearly say "Modified from StablEdge Me — not an official build", name who made the changes and link back to this repository, and if the build never calls itself official. See [TRADEMARKS.md](TRADEMARKS.md) for the full conditions.

「StablEdge」「StablEdge Me」「稳定岛」名称和 Logo 是商标，不随 FSL 或 Apache-2.0 授权。修改版可以继续用 StablEdge 的名字和图标，条件是：在「关于」页、下载页或商店页、发布说明里醒目写明「基于 StablEdge Me 修改，非官方版本」，写上修改者，链接回本仓库，并且不得自称官方版。完整条件见 TRADEMARKS.md。
