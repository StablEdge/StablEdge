# Portable git (bundle drop-in)

运行时 git 解析优先用系统 PATH 上的 `git`；系统缺失时回退到这里打包的**便携 git**
（见 `src-tauri/src/git_bin.rs` 的 `resolve` 候选）。

本目录随安装包分发（`tauri.conf.json` 的 `bundle.resources` 已登记
`resources/git/` → `git/`）。**便携 git 二进制本身不入源码仓**（体量原因，Windows
MinGit 约 40–50MB），需在打 release 包前放入：

- Windows（MinGit）：解压到本目录，使 `resources/git/cmd/git.exe` 存在。
  下载：https://github.com/git-for-windows/git/releases （`MinGit-*-64-bit.zip`）
- macOS：**打 release 时捆绑便携 git**（因为 macOS 不保证有可用 git——`/usr/bin/git`
  仅在装了 Xcode / CLT 时才是真 git，否则是会失败的 stub）。布局：
  `resources/git/bin/git` + `resources/git/libexec/git-core/` + `resources/git/share/git-core/templates/`。
  **两个 mac 包最低都是 macOS 12**：取自 macOS 12 上 Command Line Tools 14.2 的 git 2.37.1（`minos 11.0`），
  按目标架构对全部 Mach-O `lipo -thin`；不要用 Xcode / CLT 15+ 的 git（要求 macOS 14，见保护清单 §38）。
  这类 Apple 自带的 git（`otool -L` 依赖全在 `/usr/lib` 与 `/System`，每台 mac 自带，
  故可移植；git 以自身 realpath 反推 `../libexec/git-core` exec-path，无需设
  `GIT_EXEC_PATH`）。组装时须删掉指向未打包 `bin/` 工具的悬空软链（`git-shell` /
  `scalar`），否则 Tauri `build.rs` 资源校验会失败。运行时解析见
  `src-tauri/src/git_bin.rs`（macOS 候选含 `../Resources/git/bin/git`）。
- Linux：通常依赖系统 git，无需便携兜底；如需，放到 `resources/git/bin/git`。

缺失时：应用静默回退系统 git；`resource_check` 在启动期给出 **warning**（非致命，
错误码 `RESOURCE_PORTABLE_GIT_MISSING`）。macOS release 因已捆绑，正常不触发该 warning。
