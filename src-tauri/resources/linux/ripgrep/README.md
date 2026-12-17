# Linux ripgrep (bundle drop-in)

本目录放 Linux 版 `rg` 可执行文件，只在 Linux 打包时使用：`tauri.linux.conf.json`
的 `bundle.resources` 把 `resources/linux/ripgrep/` 登记为包内 `ripgrep/`，宿主在非
Windows 上按 `<资源目录>/ripgrep/rg` 查找（见 `src-tauri/src/runtime_bin.rs` 的
`rg_exe`），找不到时退回系统 PATH。

- `rg` 二进制**不入源码仓**（已在根 `.gitignore` 忽略），打包前由
  `scripts/linux/prepare-runtimes.mjs` 放入本目录。
- 上游包里的许可文件 `COPYING`、`LICENSE-MIT`、`UNLICENSE` 和 `rg` 一起解到本目录、
  一起进包（同样不入源码仓）。清单在 `scripts/linux/runtimes-constants.mjs` 的
  `RG_LICENSE_FILES`，包检查要求这三个文件在包里。
- 本目录（连同这份 README）必须存在：Tauri 构建脚本会检查 `bundle.resources`
  里的每个源路径，缺失会让 Linux 上的 `cargo build` 直接失败。
