# Bundled Node.js runtime (bundle drop-in)

本目录随安装包分发（`tauri.conf.json` 的 `bundle.resources` 已登记
`resources/node/` → `node/`）。它为 agent 的 `shell_execute` 提供内置的
`node` / `npm` / `npx` 能力，使新电脑、无 Node 环境的用户也能直接运行
JavaScript / 前端工具链任务，而**不污染用户系统 PATH**——运行期仅对
`shell_execute` 子进程注入本目录（见 `src-tauri/src/runtime_bin.rs`）。

**Node 二进制本身不入源码仓**（体量原因，Windows 版约 30–60MB），需在打
release 包前放入：

- Windows：下载官方 zip（`node-vXX.X.X-win-x64.zip`，
  https://nodejs.org/en/download ），解压使本目录直接包含：
  ```
  resources/node/
  ├── node.exe
  ├── npm
  ├── npm.cmd
  ├── npx
  ├── npx.cmd
  └── node_modules/
      └── npm/
  ```
  注意：`npm.cmd` / `npx.cmd` 依赖同目录的 `node.exe` 与
  `node_modules/npm/`，不能只拷贝 `node.exe`。
- macOS / Linux：下载对应 tar（`node-vXX.X.X-darwin-*` /
  `node-vXX.X.X-linux-x64`），使 `resources/node/bin/node` 存在，
  `bin/` 下含 `npm` / `npx` 软链。

缺失时：应用静默回退系统 PATH 的 `node`（若有）；`resource_check` 在启动期
给出 **warning**（错误码 `RESOURCE_BUNDLED_NODE_MISSING`）。**打包正式化
（生产 release）时此条会升格为致命**，与 bundled CPython 同口径。
