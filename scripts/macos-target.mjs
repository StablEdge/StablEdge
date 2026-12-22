/**
 * macOS 发版目标架构的唯一解析口（仅 darwin 消费；Windows 链路不引用本模块的任何结果）。
 *
 * `STABLEDGE_MACOS_TARGET`：
 *   - 未设（或空串）：目标 = 本机架构（`process.arch`），发版脚本不给 tauri 传 `--target`，
 *     产物仍在 `<target>/release`——Apple 芯片默认行为与引入本模块前一致；
 *   - `aarch64` / `x86_64`：显式目标。release.mjs 总是给 `tauri build` 传 `--target <triple>`
 *     （即使与本机相同），产物固定在 `<target>/<triple>/release`（见 target-dir.mjs）；
 *   - 其它值：直接报错退出，不猜测。
 *
 * 各消费方要的架构名不一样，集中在这里换算，避免各脚本各写一份 `process.arch === "arm64"`：
 *   - rustTriple：cargo / tauri `--target`、externalBin sidecar 文件名后缀；
 *   - pkgArch：PKG 文件名（沿用 DMG 时代的命名：Apple 芯片 `aarch64`、Intel `x64`）；
 *   - swiftArch：swiftc `-target <arch>-apple-macosX`，也是 `lipo -archs` 的输出口径；
 *   - hostArchitectures：Distribution XML `<options hostArchitectures>`；
 *   - cross：目标 ≠ 本机（交叉编译：目标架构二进制不能在本机直接执行）。
 */

import { spawnSync } from "node:child_process";

export const MACOS_TARGET_ENV = "STABLEDGE_MACOS_TARGET";

const TARGETS = {
  aarch64: {
    arch: "aarch64",
    rustTriple: "aarch64-apple-darwin",
    pkgArch: "aarch64",
    swiftArch: "arm64",
    hostArchitectures: "arm64",
  },
  x86_64: {
    arch: "x86_64",
    rustTriple: "x86_64-apple-darwin",
    pkgArch: "x64",
    swiftArch: "x86_64",
    hostArchitectures: "x86_64",
  },
};

/** Node 的 `process.arch` → 本模块的架构名。 */
const NODE_ARCH = { arm64: "aarch64", x64: "x86_64" };

export class MacosTargetError extends Error {}

/** tauri.conf.json externalBin 里按 `<name>-<triple>` 取的两个 sidecar。 */
export const EXTERNAL_BIN_SIDECARS = Object.freeze(["agent-sidecar", "channel-connector"]);

/**
 * 交叉编译时 release.mjs step 5/6 的本机 cargo 构建（check:codegen、test:rust）会跑 tauri 的 build
 * script，它按**本机** triple 校验 externalBin 是否存在；而 check-bundle --pre 要求 binaries/ 里只有目标
 * triple 的 sidecar。两者之间只能临时放本机 triple 的空占位（保护清单 §53）。返回要占位的文件名；
 * 非交叉编译返回空数组。
 */
export function hostSidecarPlaceholderNames(target) {
  if (!target?.cross || !target.hostArch || !TARGETS[target.hostArch]) return [];
  const hostTriple = TARGETS[target.hostArch].rustTriple;
  return EXTERNAL_BIN_SIDECARS.map((name) => `${name}-${hostTriple}`);
}

/** 本机架构（`aarch64` / `x86_64`）；不认识的 Node 架构返回 null。 */
export function hostMacosArch(nodeArch = process.arch) {
  return NODE_ARCH[nodeArch] ?? null;
}

/**
 * 解析 macOS 目标。
 * @param {{ env?: Record<string, string | undefined>; nodeArch?: string }} [opts]
 * @returns {{ arch: string; rustTriple: string; pkgArch: string; swiftArch: string;
 *   hostArchitectures: string; hostArch: string | null; hostSwiftArch: string | null;
 *   explicit: boolean; cross: boolean }}
 */
export function resolveMacosTarget({ env = process.env, nodeArch = process.arch } = {}) {
  const hostArch = hostMacosArch(nodeArch);
  const raw = (env[MACOS_TARGET_ENV] ?? "").trim();
  const explicit = raw !== "";
  let arch;
  if (explicit) {
    if (!Object.hasOwn(TARGETS, raw)) {
      throw new MacosTargetError(
        `${MACOS_TARGET_ENV}=${raw} 非法：只允许 aarch64 / x86_64（不设 = 本机架构）。`,
      );
    }
    arch = raw;
  } else {
    if (!hostArch) {
      throw new MacosTargetError(
        `无法识别本机架构 process.arch=${nodeArch}；请显式设置 ${MACOS_TARGET_ENV}=aarch64|x86_64。`,
      );
    }
    arch = hostArch;
  }
  return {
    ...TARGETS[arch],
    hostArch,
    hostSwiftArch: hostArch ? TARGETS[hostArch].swiftArch : null,
    explicit,
    cross: arch !== hostArch,
  };
}

/**
 * 发版链路是否给 tauri 传 `--target`，以及产物目录是否带 triple 一层：
 * 只有显式设置了 `STABLEDGE_MACOS_TARGET` 才返回 triple，否则 null（维持不传 `--target`）。
 */
export function macosTauriTargetTriple(opts) {
  const target = resolveMacosTarget(opts);
  return target.explicit ? target.rustTriple : null;
}

/** 脚本入口用：非法值打印 `[prefix] FAIL: ...` 后退出 1。 */
export function resolveMacosTargetOrExit(prefix, opts) {
  try {
    return resolveMacosTarget(opts);
  } catch (e) {
    if (!(e instanceof MacosTargetError)) throw e;
    console.error(`[${prefix}] FAIL: ${e.message}`);
    process.exit(1);
  }
}

/** 一行日志描述，如 `x86_64 (x86_64-apple-darwin, cross from aarch64)`。 */
export function describeMacosTarget(target) {
  const notes = [target.rustTriple];
  if (target.cross) notes.push(`cross from ${target.hostArch ?? "unknown"}`);
  if (!target.explicit) notes.push(`${MACOS_TARGET_ENV} unset → host`);
  return `${target.arch} (${notes.join(", ")})`;
}

/**
 * `lipo -archs <file>` 的输出（如 `x86_64` / `arm64` / `x86_64 arm64`）拆成数组。
 * 读不到（不是 Mach-O、lipo 不在）返回 null，调用方自行报错。
 */
export function parseLipoArchs(stdout) {
  const archs = String(stdout ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return archs.length > 0 ? archs : null;
}

/** 二进制是否含目标架构切片（thin 等于目标，或 universal 含目标）。 */
export function archsInclude(archs, swiftArch) {
  return Array.isArray(archs) && archs.includes(swiftArch);
}

/** 跑 `lipo -archs`（跟随符号链接）；失败返回 null。 */
export function readLipoArchs(file, spawn = spawnSync) {
  const r = spawn("lipo", ["-archs", file], { encoding: "utf-8" });
  if (r.error || r.status !== 0) return null;
  return parseLipoArchs(r.stdout);
}

/**
 * 校验一个 Mach-O 含目标架构：通过返回 null，不通过返回失败描述（调用方决定 fail 文案前缀）。
 * @param {string} file
 * @param {{ swiftArch: string }} target
 */
export function checkBinaryArch(file, target, spawn = spawnSync) {
  const archs = readLipoArchs(file, spawn);
  if (!archs) return `无法读取架构（lipo -archs 失败，文件缺失或不是 Mach-O）`;
  if (!archsInclude(archs, target.swiftArch)) {
    return `架构为 ${archs.join(" ")}，目标需要 ${target.swiftArch}`;
  }
  return null;
}
