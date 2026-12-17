import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveReleaseDir } from "./target-dir.mjs";
import { WINDOWS_SIGN_ENV, signWindowsFile } from "./windows-sign.mjs";

const missing = WINDOWS_SIGN_ENV.filter((key) => !process.env[key]);
if (missing.length > 0) {
  console.error(`[sign-main] missing env: ${missing.join(", ")}`);
  process.exit(1);
}

// 仓库根从脚本自身位置推，不用 cwd：tauri 调 beforeBundleCommand 时的工作目录
// 是它自己的约定，换个 bundler 版本就可能不同，而脚本相对仓库的位置是固定的。
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 参数给主程序文件名（Me 是 stabledge-me.exe，见 build-me.mjs）；不给就是团队版的 agent-desktop.exe。
const mainExe = process.argv[2] || "agent-desktop.exe";
const executable = path.join(resolveReleaseDir(repoRoot), mainExe);

process.exit(signWindowsFile(executable, { label: "sign-main" }));
