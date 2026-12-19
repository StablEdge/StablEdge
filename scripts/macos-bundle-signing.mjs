/**
 * macOS 打包前的随包运行时准备：捆绑 CPython 校验 / Developer ID 预签名、pc-control
 * 原生宿主 pc-host 构建、合盖助手构建。me-mac 分支给 build-me.mjs 用（保护清单 §98；与 mac-internal
 * 分支同名文件同源，正式版 release.mjs 里还是各自内联的一份）。
 *
 * 失败一律抛 Error，由调用方决定记录方式与退出码。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** 合盖助手可执行文件名（保护清单 §47），须与对应 LaunchDaemon plist 的 BundleProgram 一致。 */
export const LID_HELPER_NAME = {
  release: "stabledge-lid-helper",
  me: "stabledge-lid-helper-me",
};

/** 合并 domode 易被覆盖的 macOS 专属行为的守护测试（与 release.mjs 的 MACOS_GUARD_TESTS 同一份名单）。 */
export const MACOS_GUARD_TESTS = [
  "src/components/Auth/LoginBackground.test.tsx",
  "src/platform/dialog.test.ts",
  "src/platform/macosInfoPlist.test.ts",
  "src/platform/macosRipgrep.test.ts",
  "src/platform/macosGitConfig.test.ts",
  "src/platform/systemPrivacy.test.ts",
  "src/features/system-privacy/SystemPrivacyPrompt.test.tsx",
  "plugin/com.stabledge.pc-control.macos/tests/macosPcControl.test.js",
  "plugin/com.stabledge.pc-control.macos/tests/worker.test.js",
];

/**
 * 入 git、mac 上要直接执行的文件（git 里是 100755）。公开导出树经 Windows 提交、或在 Windows 上检出时没有可执行位，
 * 随包的 rg / ffmpeg 不可执行会让 check-bundle --post 失败，交叉编的链接包装不可执行则 cargo 调不起来（§98）。
 */
export const MACOS_TRACKED_EXECUTABLES = [
  "src-tauri/resources/ripgrep-macos/rg",
  "src-tauri/resources/ffmpeg-macos/ffmpeg",
  "scripts/macos-cc-no-fixup-chains.sh",
  "scripts/ffmpeg/build-ffmpeg-macos.sh",
];

/**
 * 给 MACOS_TRACKED_EXECUTABLES 里存在但缺可执行位的文件补上 u+x/g+x/o+x，返回补过的相对路径。
 * 不存在的跳过（由各自的检查报缺）。
 */
export function ensureMacosTrackedExecutables(desktopRoot, files = MACOS_TRACKED_EXECUTABLES) {
  const fixed = [];
  for (const rel of files) {
    const file = path.join(desktopRoot, rel);
    if (!fs.existsSync(file)) continue;
    const mode = fs.statSync(file).mode;
    if ((mode & 0o111) === 0o111) continue;
    fs.chmodSync(file, mode | 0o111);
    fixed.push(rel);
  }
  return fixed;
}

function bundledPythonDir(desktopRoot) {
  return path.join(desktopRoot, "src-tauri", "resources", "python");
}

/**
 * 确认 `resources/python/bin/python3` 已就位（运行时由它建 venv 跑 python_execute；
 * 缺了打包阶段必须 hard fail）。runtime 二进制走 .gitignore，每台构建机本地 provision。
 */
export function assertBundledMacosPython(desktopRoot) {
  const basePy = path.join(bundledPythonDir(desktopRoot), "bin", "python3");
  if (fs.existsSync(basePy)) return path.relative(desktopRoot, basePy);
  throw new Error(
    `缺少捆绑 CPython：${path.relative(desktopRoot, basePy)} 不存在。` +
      " 请按 src-tauri/resources/python/README.md 把 python-build-standalone 的" +
      " bin/include/lib/share 拷进 resources/python/（或 build-me 带 --resources-from）。",
  );
}

/** 列出 `resources/python/` 下所有 Mach-O 文件（只对 .so / .dylib / 有执行位的文件跑 `file`）。 */
function listMacosMachOFiles(pythonDir) {
  const script =
    `find "${pythonDir}" -type f ` +
    `\\( -name '*.so' -o -name '*.dylib' -o -perm +111 \\) ` +
    `-exec sh -c 'file -b "$1" | grep -q "Mach-O" && echo "$1"' _ {} \\;`;
  const r = spawnSync("bash", ["-c", script], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`列举捆绑 CPython Mach-O 失败：${r.stderr || r.stdout}`);
  return (r.stdout || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 对捆绑 CPython 的每个 Mach-O 做 Developer ID + hardened runtime 签名，必须在 tauri build 之前
 * （.app 封印时原样拷入）。解释器 `bin/python3.12` 额外带 entitlements，最后签。返回签名的文件数。
 */
export function signBundledMacosPython(desktopRoot, identity) {
  const pythonDir = bundledPythonDir(desktopRoot);
  const entitlements = path.join(desktopRoot, "src-tauri", "entitlements.plist");
  if (!fs.existsSync(entitlements)) {
    throw new Error(`缺少 entitlements：${path.relative(desktopRoot, entitlements)}`);
  }
  const machoFiles = listMacosMachOFiles(pythonDir);
  if (machoFiles.length === 0)
    throw new Error("捆绑 CPython 下未找到任何 Mach-O，疑似 provision 不完整。");
  const interp = machoFiles.filter((f) => path.basename(f) === "python3.12");
  const libs = machoFiles.filter((f) => path.basename(f) !== "python3.12");
  for (const f of [...libs, ...interp]) {
    const args = ["--force", "--options", "runtime", "--timestamp"];
    if (path.basename(f) === "python3.12") args.push("--entitlements", entitlements);
    args.push("--sign", identity, f);
    const r = spawnSync("codesign", args, { stdio: "inherit" });
    if (r.status !== 0) {
      throw new Error(`codesign 失败：${path.relative(desktopRoot, f)}（exit ${r.status}）`);
    }
  }
  const verify = spawnSync("codesign", ["-dvv", path.join(pythonDir, "bin", "python3.12")], {
    encoding: "utf-8",
  });
  const out = `${verify.stdout || ""}${verify.stderr || ""}`;
  if (/Signature=adhoc/.test(out) || !/Authority=Developer ID Application/.test(out)) {
    throw new Error(`捆绑 CPython 解释器签名校验未通过（仍是 adhoc 或非 Developer ID）：\n${out}`);
  }
  return machoFiles.length;
}

/** 编译「电脑控制」原生宿主 pc-host（14 / 12 两个变体，§39），签名模式下预签名。 */
export function buildMacosPcControlHost(desktopRoot, identity) {
  const args = ["scripts/build-pc-control-macos.mjs", "--force"];
  if (identity) args.push("--sign", identity);
  const r = spawnSync("node", args, { cwd: desktopRoot, stdio: "inherit" });
  if (r.status !== 0) {
    throw new Error(
      `pc-control 宿主 pc-host 构建${identity ? " / 签名" : ""}失败（exit ${r.status}）`,
    );
  }
}

/**
 * 构建「合盖继续工作」后台助手（§47），签名模式下 Developer ID + hardened runtime 预签名。它经
 * bundle.macOS.files 拷进 Contents/MacOS，bundler 与 pkg-macos 都不会再签它，必须在 tauri build 之前签好。
 * `name`：Me 传 LID_HELPER_NAME.me，与 com.stabledge.me.lidhelper.plist 的 BundleProgram 一致。
 */
export function buildMacosLidHelper(desktopRoot, identity, name = LID_HELPER_NAME.release) {
  const args = ["scripts/build-lid-helper-macos.mjs", "--force", "--name", name];
  if (identity) args.push("--sign", identity);
  const r = spawnSync("node", args, { cwd: desktopRoot, stdio: "inherit" });
  if (r.status !== 0) {
    throw new Error(
      `合盖后台助手 ${name} 构建${identity ? " / 签名" : ""}失败（exit ${r.status}）`,
    );
  }
}
