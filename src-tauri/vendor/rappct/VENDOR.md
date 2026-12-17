# vendor/rappct（StablEdge 副本）

## 来源

- crates.io `rappct 0.13.3`（MIT，许可证见同目录 `LICENSE`，原样保留），从本机 cargo 注册表缓存
  `%USERPROFILE%\.cargo\registry\src\index.crates.io-*\rappct-0.13.3\` 复制。
- 只复制构建与 `Cargo.toml` 声明的目标需要的文件：`src/`、`examples/`、`tests/`、`Cargo.toml`、
  `Cargo.toml.orig`、`Cargo.lock`、`.cargo_vcs_info.json`、`LICENSE`、`README.md`、`CHANGELOG.md`。
  上游仓库的开发辅助文件（`.github/`、`.githooks/`、`.claude/`、`AGENTS.md`、`CLAUDE.md`、`scripts/`、
  `docs/` 等）未复制：它们与编译无关，其中 `AGENTS.md` / `CLAUDE.md` 还会被编码代理当成本目录的工作约定。
- 经 `src-tauri/Cargo.toml` 的 `[patch.crates-io] rappct = { path = "vendor/rappct" }` 生效；同一份副本也替换
  `stabledge-wfp-helper`（`features = ["net"]`）在宿主构建图里的 rappct。

## 改动（只有一处，带 `StablEdge patch` 注释）

`src/launch/mod.rs`：

1. `LaunchOptions` 新增 `pub creation_flags: u32`，`Default` 里为 `0`（与上游行为完全相同）。
2. `launch_impl` 拼 `CreateProcessW` 的 `dwCreationFlags` 时，在上游的 `EXTENDED_STARTUPINFO_PRESENT`
   / `CREATE_UNICODE_ENVIRONMENT` / `CREATE_SUSPENDED` 之后 `flags |= PROCESS_CREATION_FLAGS(opts.creation_flags)`；
   为此在 `windows::Win32::System::Threading` 的 import 里加了 `PROCESS_CREATION_FLAGS`。

上游其他逻辑一律未动。

## 原因

上游 0.13.3 的 `CreateProcessW` 只带上面三个标志，`LaunchOptions` 也没有任何能传 creation flags 或
show-window 的字段。宿主 `agent-desktop.exe` 是 GUI 进程、自己没有控制台，而沙箱插件 Worker（node.exe /
python.exe）是控制台程序，系统于是给它新建一个**可见的 conhost 窗口**：插件后台（示例卡片、顶栏、Agent
调插件）第一次拉起沙箱 Worker 时就弹出终端窗口。0.4.5 用的同样是 rappct 0.13.3，线上版本同样受影响；
0.4.6 起修复。

宿主侧取值只在 `src-tauri/src/process/no_window.rs`（`windows_creation_flags()`，即 `CREATE_NO_WINDOW`），
调用点：

- `src-tauri/src/plugin/process/windows_options.rs`：插件 / 全局 Worker 的沙箱启动参数；
- `src-tauri/src/security/sandbox/windows_launch.rs`：Skill 脚本沙盒。

`scripts/check-host-spawn-no-window.mjs`（`check:host-spawn-no-window`，在 `check:all` 里）拦截
`launch_in_container*` 调用点漏传这个值。插件靠 stdin/stdout 管道通信，`creation_flags` 不得含
`DETACHED_PROCESS` / `CREATE_NEW_CONSOLE`。

## 以后升级 rappct 时

- 版本号变了以后 cargo 不会再应用本 patch（并提示 `patch was not used`）：要么按新版本重新复制并重做上面的
  改动，要么确认上游已提供等价字段后删除本目录与 `[patch.crates-io]` 里的 `rappct` 一行，并把宿主两处
  `creation_flags:` 改成上游字段。
- 重做时先看新版本 `launch/mod.rs` 拼 flags 的位置是否仍然只有一处 `CreateProcessW`；新增的启动函数
  也要 OR 进 `creation_flags`。
- `src-tauri/wfp-helper` 单独构建时用它自己的 `Cargo.lock`，不经过本副本；它只用 rappct 的 SID / 防火墙
  能力，不经 rappct 起进程，不受影响。
- 本副本不是 `src-tauri` 的工作区成员，`cargo test` 不跑它自带的测试。宿主侧的回归由
  `plugin::process::windows::launch_options::tests` 与 `process::no_window::tests` 覆盖。
- 改完要更新 `src-tauri/Cargo.lock`（rappct 的 `source` / `checksum` 会变成本地路径）。

## 移除条件

上游 rappct 的 `LaunchOptions` 提供 creation flags（或等效的隐藏控制台选项）并发布后，升级到该版本、删除
本目录与 patch 行。
