# 第三方声明（Third-Party Notices）

本文件列出随 StablEdge 桌面端安装包一起分发的第三方资源及其许可。

## HarmonyOS Sans

- 版权方：Copyright 2021 Huawei Device Co., Ltd.
- 许可：HarmonyOS Sans Fonts License Agreement
- 许可原文：[`public/licenses/HarmonyOS-Sans-LICENSE.txt`](public/licenses/HarmonyOS-Sans-LICENSE.txt)（随前端产物进入安装包，路径 `licenses/HarmonyOS-Sans-LICENSE.txt`；与字体包自带的 LICENSE.txt 逐字一致，仅去掉了原件末尾的 NUL 填充字节）；字体目录里另放了一份同样的 `LICENSE.txt` 和说明 `README.md`。字体不按 FSL-1.1-ALv2 授权，以后也不会转为 Apache-2.0
- 随包字重（目录 `public/fonts/harmonyos-sans-sc/`）：

  | 文件                            | 字重           |
  | ------------------------------- | -------------- |
  | `HarmonyOS_Sans_SC_Regular.ttf` | Regular（400） |
  | `HarmonyOS_Sans_SC_Medium.ttf`  | Medium（500）  |
  | `HarmonyOS_Sans_SC_Bold.ttf`    | Bold（700）    |

- 修改情况：**未修改**，按华为发布的原始 ttf 文件分发（未转格式、未子集化），与字体包内同名文件的 SHA256 一致。
- 软件内声明：设置 › 关于 中显示「本软件使用 HarmonyOS Sans 字体」（协议第 2 条第 1 项）。
- 分发方式：仅作为本软件的界面字体随软件一起分发，不单独分发或出售（协议第 2 条第 3 项）。

## FFmpeg

- 用途：Agent 工具「音视频转文字」（`transcribe_media`）在本机把音频、视频文件里的声音转成识别服务接受的格式（16 kHz 单声道 Opus / FLAC / WAV），必要时按时长切段。
- 版本：FFmpeg 9.0.2，源码 <https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz>（SHA-256 `8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e`，已核对官方签名）。
- 版权方：FFmpeg 的各位贡献者，见 <https://ffmpeg.org>。
- 许可：GNU Lesser General Public License 2.1 或更高版本（LGPL-2.1-or-later）。编译时没有开启 `--enable-gpl`、`--enable-nonfree`、`--enable-version3`，`check:release` 会拦截这三项（`scripts/check-release-ffmpeg.mjs`）。
- 许可原文：随包 `ffmpeg/COPYING.LGPLv2.1`、`ffmpeg/FFMPEG-LICENSE.md`（仓库内 `src-tauri/resources/ffmpeg/`）。
- 编进来的第三方库：libopus 1.6.1（BSD 三条款，Copyright Xiph.Org Foundation 等），源码 <https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz>（SHA-256 `6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1`），许可原文随包 `ffmpeg/OPUS-COPYING`。
- 修改情况：**未修改上游源码**。只用 configure 参数裁掉了视频、网络和不需要的格式，产物是不依赖其他 DLL 的单个 `ffmpeg.exe`；完整的 configure 行、编译器版本和 exe 的 SHA-256 见随包 `ffmpeg/build-info.txt`，编译脚本见 `scripts/ffmpeg/build-ffmpeg.sh`。
- 对应源码：编译脚本会把两份上游源码包、编译脚本和构建记录打成 `stabledge-ffmpeg-<版本>-src.tar`（LGPL 第 4 条、第 6 条）。StablEdge Me 把它作为 GitHub Release 的资产发布，0.4.6 是 `stabledge-ffmpeg-9.0.2-src.tar`：<https://github.com/StablEdge/stabledge/releases/download/v0.4.6/stabledge-ffmpeg-9.0.2-src.tar>；团队版放在更新服务器上安装包所在的下载目录。用户可以用自己编译的 `ffmpeg.exe` 替换安装目录里的同名文件。
- 软件内声明：设置 › 关于 中显示「本软件使用了 FFmpeg 项目的代码，按 LGPLv2.1 授权……」。

## ripgrep

- 用途：在本机工作区里搜索文本（Agent 的文件搜索工具，以及工作区的搜索与替换）。
- 版本：ripgrep 14.1.1（rev 4649aa9700），上游仓库 <https://github.com/BurntSushi/ripgrep>，tag `14.1.1`。
- 版权方：Copyright (c) 2015 Andrew Gallant。
- 许可：MIT 与 Unlicense 双许可，可任选其一（见随包 `ripgrep/COPYING`）。
- 许可原文：随包 `ripgrep/COPYING`、`ripgrep/LICENSE-MIT`、`ripgrep/UNLICENSE`（仓库内 `src-tauri/resources/ripgrep/`），与上游 tag `14.1.1` 仓库根目录的同名文件逐字节一致。`check:release` 会检查：安装包带了 ripgrep 就必须带齐这三份和下一节 PCRE2 的许可文件（`scripts/check-release-resources.mjs`）。
- 修改情况：**未修改上游源码，也没有重新编译**。`rg.exe` 是上游官方发布包 `ripgrep-14.1.1-x86_64-pc-windows-msvc.zip` 里的同名文件，只加了本公司的代码签名。
- 编进来的第三方库：PCRE2 10.43，见下一节。

## PCRE2

- 用途：正则表达式库。没有单独的文件，是静态链接在随包 `ripgrep/rg.exe` 里的（`rg --pcre2-version` 报 `PCRE2 10.43`）。
- 版本：PCRE2 10.43，上游仓库 <https://github.com/PCRE2Project/pcre2>，tag `pcre2-10.43`。
- 版权方：University of Cambridge（基础库，1997-2024）、Zoltan Herczeg（JIT 部分，2009-2024），完整的版权声明见许可原文。
- 许可：BSD 三条款（BSD-3-Clause），并附 PCRE2 的例外条款（SPDX：`BSD-3-Clause WITH PCRE2-exception`）。例外条款的意思是：「二进制分发须附带版权与许可声明」这一条不沿软件链逐层向下传递——软件包 A 包含 PCRE2 时须遵守，包含 A 的软件包 B 只要不单独使用 PCRE2 就不受这一条约束。本软件不依赖这条例外，照常随包附上许可原文。
- 许可原文：随包 `ripgrep/LICENCE-PCRE2`（仓库内 `src-tauri/resources/ripgrep/LICENCE-PCRE2`），内容与上游 tag `pcre2-10.43` 仓库根目录的 `LICENCE` 逐字节一致，只是文件名加了后缀，以免和 ripgrep 自己的许可文件混在一起。
- 修改情况：**未修改**。本软件没有编译或改动 PCRE2，它是随上游官方发布的 `rg.exe` 一起带进来的。

## Windows Terminal（便携版）

- 用途：终端版 StablEdge（`stabledge-tui`）在 Windows 上的终端窗口。0.4.6 起随安装包和纯终端版 zip 一起分发，装在安装目录 `wt/` 下，以便携模式运行，不注册成系统应用，也不读写用户自己的 Windows Terminal 配置。
- 版本：Windows Terminal 1.25.3131.0（exe 内部版本 1.25.261109001），上游仓库 <https://github.com/microsoft/terminal>，tag `v1.25.3131.0`；取自官方发布包 <https://github.com/microsoft/terminal/releases/download/v1.25.3131.0/Microsoft.WindowsTerminal_1.25.3131.0_x64.zip>（SHA-256 `273d6f1502eca1b5bd95c43f5d4d7ec72cc503df340102f8659717e5bead3437`，与发布页公布的值一致）。
- 版权方：Copyright (c) Microsoft Corporation。
- 许可：MIT。
- 许可原文：随包 `wt/LICENSE`（仓库内 `src-tauri/resources/wt/LICENSE`），与上游 tag `v1.25.3131.0` 仓库根目录的 `LICENSE` 逐字节一致（官方 zip 里没有这份文件，是我们补进去的）。
- 编进来的第三方组件：jsoncpp、fmt、cmark、GSL、Microsoft.UI.Xaml、wil 等，各按自己的许可，声明原文见官方 zip 自带的随包 `wt/NOTICE.html`。
- 随带字体：Cascadia Code / Cascadia Mono 2407.024，按 SIL Open Font License 1.1（OFL-1.1）分发；许可原文随包 `wt/CASCADIA-LICENSE`，与上游 <https://github.com/microsoft/cascadia-code> tag `v2407.24` 的 `LICENSE` 逐字节一致。
- 修改情况：**未修改上游源码，也没有重新编译或重新签名**。除我们补的 `LICENSE`、`CASCADIA-LICENSE`、构建记录 `build-info.txt`、逐文件校验清单 `SHA256SUMS` 和空的便携标记 `.portable` 外，其余文件都是官方 zip 里的原件，exe / dll 上是 Microsoft Corporation 的 Authenticode 签名。`.portable` 让 Windows Terminal 进入便携模式，设置写在 `wt/settings/` 下。`check:release` 会逐文件核对 SHA-256、版本和许可文件（`scripts/check-release-wt.mjs`）。

## Git for Windows（便携 git，MinGit）

- 用途：Agent 和工作区的 git 操作。优先用系统里已安装的 git，系统里没有时才用随包的这一份（安装目录 `git/`）。
- 版本：Git for Windows 2.54.0.windows.1 的 MinGit 64 位包（`git --version` 报 `git version 2.54.0.windows.1`），发布页 <https://github.com/git-for-windows/git/releases/tag/v2.54.0.windows.1>。
- 版权方：Git 的各位贡献者（Linus Torvalds 等），见 <https://git-scm.com>；MinGit 里一起带的其他组件各有版权方，见各自的许可文件。
- 许可：Git 本体按 GNU General Public License 第 2 版（GPL-2.0-only）。MinGit 里一起带的其他组件（curl、OpenSSL、OpenSSH、libssh2、nghttp2、zlib、zstd、brotli、PCRE2、expat、libffi、libiconv、gettext 运行库、GCC 运行库、ncurses、SQLite 等）各按自己的许可，以各组件的许可文件为准。
- 许可原文：随包 `git/LICENSE.txt`（GPL 第 2 版全文）；其他组件的许可在随包 `git/mingw64/share/licenses/`、`git/usr/share/licenses/` 下，每个组件一个目录。这些文件都是上游 MinGit 包自带的，仓库里不存（便携 git 整个目录不入库，打包前放入）。`check:release` 会检查：安装包带了便携 git 就必须带 `git/LICENSE.txt`（`scripts/check-release-resources.mjs`）。
- 修改情况：**未修改上游源码，也没有重新编译**，用的是上游官方发布的 MinGit 包里的文件；`git.exe` 上是上游维护者的代码签名，签名有效。
- 对应源码：Git 本体对应 tag `v2.54.0.windows.1`（提交 `2b8a3ab140826ac423c2845ef81d4c6ac4f7bf3c`）的源码包（GPL 第 2 版第 3 条）。StablEdge Me 把它作为 GitHub Release 的资产发布，0.4.6 是 `git-for-windows-2.54.0.windows.1-src.tar.gz`：<https://github.com/StablEdge/stabledge/releases/download/v0.4.6/git-for-windows-2.54.0.windows.1-src.tar.gz>；团队版放在更新服务器上安装包所在的下载目录。备用地址是上游同一 tag 的源码包 <https://github.com/git-for-windows/git/archive/refs/tags/v2.54.0.windows.1.tar.gz>。
- 书面源码提供承诺：MinGit 里其他按 GPL 或 LGPL 授权的组件（如 msys2 运行库、gettext 和 libiconv 运行库、GCC 运行库），自我们最后一次分发该版本 MinGit 起至少三年内，任何人来信索取，我们都会提供该组件完整的对应源码，只收取实际的介质和寄送成本。来信请写到 support@stabledge.com，并注明 StablEdge 的版本。其他组件的源码和构建脚本在 Git for Windows 项目的 <https://github.com/git-for-windows/MINGW-packages>、<https://github.com/git-for-windows/MSYS2-packages>、<https://github.com/git-for-windows/build-extra>。用户可以用自己的 git 替换：系统里装了 git 时本软件优先用系统的。

## Node.js

- 用途：Agent 在本机执行命令时内置的 `node`、`npm`、`npx`（安装目录 `node/`），只注入 Agent 的命令子进程，不改系统 PATH。
- 版本：Node.js v22.23.0（`node --version`），Windows x64 官方发行包 <https://nodejs.org/dist/v22.23.0/>；自带 npm 10.9.8。
- 版权方：Copyright Node.js contributors；发行包里一起带的库（V8、OpenSSL、libuv、ICU、zlib、npm 等）各有版权方。
- 许可：Node.js 本体按 MIT；一起带的库各按自己的许可，全部汇总在同一份许可文件里。npm 按 Artistic License 2.0。
- 许可原文：随包 `node/LICENSE`（含上述各库的许可全文）；npm 及其依赖的许可在 `node/node_modules/npm/` 下。这些文件都是上游发行包自带的，仓库里不存（整个目录不入库，打包前放入）。`check:release` 会检查：安装包带了 Node.js 就必须带 `node/LICENSE`（`scripts/check-release-resources.mjs`）。
- 修改情况：**未修改，也没有重新编译**，用的是上游官方发行包里的文件；`node.exe` 的 SHA-256 与官方 `SHASUMS256.txt` 里 `win-x64/node.exe` 一项一致（`17347995af08dadcc73a1a154f0942559fbc3f37b9ba57d4576b4d2bcb2834a2`），上面是 OpenJS Foundation 的代码签名。
- 源码：<https://nodejs.org/dist/v22.23.0/node-v22.23.0.tar.gz>。

## Python

- 用途：Agent 在本机执行命令时内置的 `python`、`pip`（安装目录 `python/`），只注入 Agent 的命令子进程，不改系统 PATH；也用来运行内置技能的脚本。
- 版本：CPython 3.12.10（`python --version`），Windows x64 官方安装器 <https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe> 的完整安装。
- 版权方：Copyright (c) 2001-2023 Python Software Foundation；发行包里一起带的库（bzip2、libffi、Tcl/Tk 等）各有版权方。
- 许可：Python Software Foundation License 第 2 版（PSF-2.0）；一起带的库和微软运行库的附加条款见同一份许可文件的「Additional Conditions for this Windows binary build」一节。
- 许可原文：随包 `python/LICENSE.txt`。这个文件是上游安装器自带的，仓库里不存（整个目录不入库，打包前放入）。`check:release` 会检查：安装包带了 Python 就必须带 `python/LICENSE.txt`（`scripts/check-release-resources.mjs`）。
- 另外预装的库：读写 Office 和 PDF 文件用的 Python 库及其依赖（openpyxl、python-docx、python-pptx、XlsxWriter、lxml、pillow、pypdf、pdfplumber、pdfminer.six、pypdfium2、cryptography 等，安装清单见 `src-tauri/resources/python/README.md`），装在 `python/Lib/site-packages/` 下。各库的许可文件在各自的 `*.dist-info` 目录里，许可有 MIT、BSD、Apache-2.0、PSF-2.0、MIT-CMU。
- 修改情况：**未修改，也没有重新编译**；`python.exe`、`python312.dll` 上是 Python Software Foundation 的代码签名，签名有效。
- 源码：<https://www.python.org/ftp/python/3.12.10/Python-3.12.10.tgz>。

## Office 处理进程的 npm 依赖里没有自带许可文件的包

读写 Office 文件的后台进程（安装目录 `office-worker/`）用到的 npm 包整目录随包分发（`office-worker/node_modules/`），各包的许可文件在各自的包目录里。下面两个包的上游发布包里没有许可文件，许可文本补在这里。两个包都是 `pptxgenjs` 声明的依赖带进来的，本软件没有修改。

另有 `isarray` 1.0.0（MIT）的包目录里也没有单独的许可文件，它的许可全文写在随包的 `office-worker/node_modules/isarray/README.md` 里。

### undici-types 5.26.5

- 位置：随包 `office-worker/node_modules/pptx-automizer/node_modules/undici-types/`。只有 TypeScript 类型声明文件（`*.d.ts`），由 `@types/node` 依赖带进来。
- 来源：npm 包 `undici-types@5.26.5`，上游仓库 <https://github.com/nodejs/undici>，tag `v5.26.5`。
- 许可：MIT（包内 `package.json` 的 `license` 字段）。下面的许可原文取自上游 tag `v5.26.5` 仓库根目录的 `LICENSE`。

```text
MIT License

Copyright (c) Matteo Collina and Undici contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### https 1.0.0

- 位置：随包 `office-worker/node_modules/https/`。这是 npm 上的一个第三方包，不是 Node.js 内置的 `https` 模块；上游发布包里只有一个 `package.json`，没有代码。
- 来源：npm 包 `https@1.0.0`（<https://www.npmjs.com/package/https>，2015 年发布），没有登记源码仓库。
- 许可：ISC（包内 `package.json` 的 `license` 字段）。上游发布包里没有许可文件，也没有版权声明行；下面是 ISC 许可的标准文本，版权方按 `package.json` 的 `author` 字段填写。

```text
ISC License

Copyright (c) hardus van der berg

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR
IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

## 改过的 Rust crate（`src-tauri/vendor/`）

这两个 crate 是从 crates.io 复制后做了最小改动的副本，经 `src-tauri/Cargo.toml` 的 `[patch.crates-io]` 替换上游版本，编进主程序。改动处带 `StablEdge patch` 注释，改动原因和移除条件见 [`src-tauri/vendor/README.md`](src-tauri/vendor/README.md)。

| crate  | 版本   | 上游                                | 许可       | 许可原文                          | 改了什么                                                                           |
| ------ | ------ | ----------------------------------- | ---------- | --------------------------------- | ---------------------------------------------------------------------------------- |
| tao    | 0.34.8 | <https://github.com/tauri-apps/tao> | Apache-2.0 | `src-tauri/vendor/tao/LICENSE`    | Windows 事件循环的 runner 计数由 `Rc` 改为 `Arc`；最小化时窗口尺寸不再回绕成极大值 |
| rappct | 0.13.3 | crates.io `rappct`                  | MIT        | `src-tauri/vendor/rappct/LICENSE` | 启动 AppContainer 进程时可以传 `creation_flags`（用于隐藏控制台窗口）              |

这两个副本不按 FSL-1.1-ALv2 授权，只按各自的许可。

## 内置技能里的第三方内容

- **skill-creator**（`python/app/skills/builtin/skill-creator/`）：来自 OpenAI 的 [openai/skills](https://github.com/openai/skills)，提交 `4ab6e0fd`，Apache-2.0，许可原文在同目录 `LICENSE.txt`。StablEdge 的修改：SKILL.md 里一段用 `<!-- stabledge:begin -->` / `<!-- stabledge:end -->` 包住的补丁，扩展了 `scripts/init_skill.py`，新增 `agents/stabledge.yaml`、`references/stabledge_yaml.md`、`scripts/generate_stabledge_yaml.py`、`requirements.txt`。其余文件与上游一致（`python/app/skills/test_builtin_skill_creator.py` 会核对）。
- **pdf**（`python/app/skills/builtin/pdf/`）：SKILL.md 和 reference.md 改写自 Anthropic 的 [anthropics/skills](https://github.com/anthropics/skills/tree/main/skills/pdf) 里的 pdf 技能，Apache-2.0，许可原文在同目录 `LICENSE.txt`。StablEdge 做了翻译、删减、重组，并补充了本软件专用的说明；`scripts/` 下的脚本是 StablEdge 自己写的。
- **docx、xlsx、pptx**：与 anthropics/skills 的同名技能比对过，内容和代码都是 StablEdge 自己写的，不是改写。

这些第三方内容不按 FSL-1.1-ALv2 授权，只按各自的许可。

## 文件类型图标（`src/assets/file-icons/`）

- 来源：[Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme)，由 `scripts/fetch-file-icons.mjs` 按官方清单下载用到的 SVG，未修改。
- 许可：MIT，Copyright (c) 2025 Material Extensions，许可原文在同目录 `LICENSE`（与取图时 5.35.0、5.40.0 版 npm 包里的 LICENSE 一致；项目最早由 Philipp Kief 发起）。

## 服务商、模型、部署方案和应用的品牌图标

- 目录：`src/assets/provider-logos/`、`src/assets/llm-icons/`、`src/assets/deploy-icons/`、`src/assets/app-brand-icons/`。
- 来源：[@lobehub/icons-static-svg](https://github.com/lobehub/lobe-icons)（MIT，Copyright (c) 2023 LobeHub）、[simple-icons](https://github.com/simple-icons/simple-icons)（CC0-1.0），或项目仓库自带的 logo（按该仓库的许可）；少数通用角标（如 `llm-icons/vip.svg`）是我们自己画的，随本项目许可。每个文件的来源、版本和处理方式登记在各目录的 `SOURCES.md`。
- 图标只用来认出是哪家服务商、哪个项目或应用。名称和标志的商标权归各自所有者，使用它们不代表合作或认可。

## 仓库内的第三方数据（不进安装包）

以下数据只供仓库里的开发期检查脚本使用，不随安装包分发，列在这里是为了记明来源与许可。

### OpenCC 简繁字表（`scripts/i18n-han-simplified.json`）

- 来源：[opencc-js](https://github.com/nk2028/opencc-js)@1.3.2 的 `cn → t` 单字转换结果；其字典数据来自 [opencc-data](https://github.com/nk2028/opencc-data) / [OpenCC](https://github.com/BYVoid/OpenCC) 的 STCharacters 字表。
- 许可：Apache License, Version 2.0（opencc-js 代码本身为 MIT，字典数据为 Apache-2.0；本仓库只用了字典数据导出的结果，未包含 opencc-js 代码）。
- 修改情况：只取 U+3400–U+9FFF 中转换结果不等于自身的单字，记下转换结果 `t`；另加的 `jis` 字段依据 WHATWG 编码标准的 Shift_JIS 解码表，不属于 OpenCC 数据。导出方式、count 与 sha256 见文件内 `$comment`。
- 用途：`scripts/i18n-cjk.mjs` 判定 ja-JP 语言包里的简体中文专用字形残留（`npm run check:i18n-cjk`）。
