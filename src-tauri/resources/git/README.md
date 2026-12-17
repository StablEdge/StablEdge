# Portable git (bundle drop-in)

运行时 git 解析优先用系统 PATH 上的 `git`；系统缺失时回退到这里打包的**便携 git**
（见 `src-tauri/src/git_bin.rs` 的 `resolve` 候选）。

本目录随安装包分发（`tauri.conf.json` 的 `bundle.resources` 已登记
`resources/git/` → `git/`）。**便携 git 二进制本身不入源码仓**（体量原因，Windows
MinGit 约 40–50MB），需在打 release 包前放入：

- Windows（MinGit）：解压到本目录，使 `resources/git/cmd/git.exe` 存在。
  下载：https://github.com/git-for-windows/git/releases （`MinGit-*-64-bit.zip`）
- macOS / Linux：通常依赖系统 / Xcode CLT 的 git，无需便携兜底；如需，放到
  `resources/git/bin/git`。

缺失时：应用静默回退系统 git；`resource_check` 在启动期给出 **warning**（非致命，
错误码 `RESOURCE_PORTABLE_GIT_MISSING`）。
