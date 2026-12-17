/**
 * P10-5a：E2E 子进程 PATH 注入。
 *
 * 设计目标：把"preflight 已经能在注册表 PATH / `~/.cargo/bin` / `~/.local/bin`
 * 兜底找到工具，但 wdio onPrepare 与 tauri-driver 子进程仍继承父进程原始
 * PATH 找不到工具"这条裂缝彻底封掉，让"`npm run test:e2e:smoke` 一键复跑"
 * 不依赖外部 shell 是否手动 prepend `~/.cargo/bin`。
 *
 * 行为：
 *   - 在父进程 `process.env.PATH` 前 prepend `~/.cargo/bin` 与 `~/.local/bin`
 *     （仅当目录真实存在时才注入；不存在的目录不写入 PATH，避免 wdio 内部
 *     某些 lint 报"PATH 含不存在目录"）；
 *   - 不修改父进程 `process.env`，所有 prepend 写在返回的新对象里，避免污染
 *     wdio launcher 自己的 env 解析；
 *   - prepend（而非 append）是有意的：父进程 PATH 里如果存在某个旧版本
 *     `cargo` / `tauri-driver`（比如 conda env 自带的玩具版本），新装到
 *     `~/.cargo/bin` 的版本必须先被命中，否则 onPrepare 调出的会是旧版本。
 *
 * 不做的：
 *   - 不在 `runs-on: ubuntu-latest` 这种纯净 CI 上做硬性侵入——`fs.existsSync`
 *     兜底足够，CI 里 `~/.cargo/bin` 不存在时 PATH 不会变。
 *   - 不读注册表 / user PATH：preflight 已用同口径搜索过，工具在那里就一定
 *     落在 `~/.cargo/bin` / `~/.local/bin` 任一目录里；本 helper 只兜底"用户
 *     自己的 cargo 安装路径"，不做更激进的 PATH 重组。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function uniqDirs(dirs) {
  const seen = new Set();
  const out = [];
  for (const d of dirs) {
    if (!d) continue;
    const norm = path.resolve(d);
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(d);
  }
  return out;
}

/**
 * 返回一份新的 env：把 `~/.cargo/bin` / `~/.local/bin` prepend 到 PATH，
 * 同时注入 `STABLEDGE_E2E_FAKE_LLM=1` 以打开 sidecar 测试通道（P10-5b）。
 *
 * 调用方应把返回值作为 spawn / spawnSync 的 `env` 选项，替代 `process.env`。
 *
 * **STABLEDGE_E2E_FAKE_LLM 注入路径（P10-5b）**：
 *   1. wdio.conf.mjs `onPrepare` 用 `buildE2eEnv()` 起 `npm run tauri build`；
 *   2. helpers/process.mjs `spawnTauriDriver` 用 `buildE2eEnv()` 起
 *      `tauri-driver`；后者继续 spawn 实际 tauri 二进制时把 env 继承下去；
 *   3. 二进制内 `src-tauri/src/sidecar/manager.rs::start` 检测到 host 进程
 *      含此变量后透传给 sidecar 子进程；
 *   4. sidecar `app/api/agent/stream_routes.py::_FAKE_E2E_MODE` 据此决定
 *      `/api/v1/agent/stream` 走 fake 通道。
 *
 * 任何一环漏注入都会让 spec 看到真实路径行为，应在 spec 启动期主动 fail
 * （sidecar fake 帧文本不出现 → spec body 文本检查超时）而不是假绿。
 */
export function buildE2eEnv() {
  const sep = process.platform === "win32" ? ";" : ":";
  const base = process.env.PATH ?? "";
  const home = os.homedir();
  const candidates = [
    process.env.STABLEDGE_E2E_DRIVER_DIR,
    path.join(home, ".cargo", "bin"),
    path.join(home, ".local", "bin"),
  ].filter((d) => d && fs.existsSync(d));
  const existing = base
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
  const merged = uniqDirs([...candidates, ...existing]);
  return {
    ...process.env,
    PATH: merged.join(sep),
    STABLEDGE_E2E_FAKE_LLM: "1",
  };
}
