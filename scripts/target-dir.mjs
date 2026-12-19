/**
 * Cargo 产物根的唯一解析口。
 *
 * `CARGO_TARGET_DIR` 一旦设置（CI 拿它把产物挪出仓库，或让多个 checkout 共用
 * 编译缓存），`tauri build` 就把主二进制和 `bundle/` 写到那里，`src-tauri/target`
 * 会是空的。发布链路上一度只有 sign-main-before-bundle.mjs 读这个变量，于是同
 * 一次构建里三个脚本对「产物在哪」给出三种答案：签名签的是真产物，产物校验去空
 * 目录 stat 出一串假缺失，stale 清理清了个不相干的目录（清不掉的旧产物只剩 mtime
 * 新鲜度检查在兜底）。所有消费方都必须问这里。
 */

import path from "node:path";

import { macosTauriTargetTriple } from "./macos-target.mjs";

/**
 * 返回绝对路径：各调用方的根不一样（check-bundle 从 `__dirname` 推，
 * beforeBundleCommand 只有 cwd），相对路径无法互通。
 *
 * 相对值按仓库根解释，而不是按 cwd。cargo 自己是按 cwd 解释的，但发布链路上这
 * 四个脚本的 cwd 各不相同（仓库根 / src-tauri / CI 工作区），按 cwd 会让它们又
 * 各自算出一个目录——正是本模块要消灭的那种分歧。绝对值是实践中的常态，相对值
 * 取一个所有人一致的锚点比取一个各自不同的锚点更安全。
 */
export function resolveTargetDir(repoRoot) {
  const override = process.env.CARGO_TARGET_DIR;
  return override ? path.resolve(repoRoot, override) : path.join(repoRoot, "src-tauri", "target");
}

/**
 * `<target>/release`：发布链路要的都是 release profile 那一层。
 *
 * macOS 显式设置了 `STABLEDGE_MACOS_TARGET` 时，release.mjs 会给 `tauri build` 传
 * `--target <triple>`，cargo 产物随之落到 `<target>/<triple>/release`，这里同步返回带
 * triple 的那一层（见 macos-target.mjs 与保护清单 §38）。未设该变量、或非 darwin，路径与
 * 引入交叉编译前完全一致——Windows 不进这个分支。
 *
 * `opts` 只为单测注入：`platform` 默认 `process.platform`，`env` 默认 `process.env`。
 */
export function resolveReleaseDir(repoRoot, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const base = resolveTargetDir(repoRoot);
  if (platform === "darwin") {
    const triple = macosTauriTargetTriple({ env: opts.env ?? process.env });
    if (triple) return path.join(base, triple, "release");
  }
  return path.join(base, "release");
}
