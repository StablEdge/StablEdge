/**
 * check-bundle --post（Windows）的包内 PE 检查，规则见 docs/release-signing.md §3.3.1：
 *   (a) 安装清单（bundler 渲染的 installer.nsi，含 resources 下全部子目录）里的每个 PE 必须验签 Valid；
 *   (b) 安装产物里认出的每个 PyInstaller onefile，把内层 PE 解出来逐个验，必须 Valid
 *       （bincache、UPX 之类把签名弄坏的，在这里当场拦住）；
 *   (c) 安装清单里不准出现 0.3.6 以前残留的 codegen 辅助程序，且安装器 PREINSTALL / PREUNINSTALL 要删掉它们。
 * 不按目录或文件名列白名单：清单里新加的目录、新加的 onefile 自动纳入。
 * (a)(b) 只在 SIGNED=1 时跑（要 signtool），(c) 总是跑。任何一项不过都列出文件名报红。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseInstalledFiles, renderedNsiPath } from "./installer-shell-release.mjs";
import { isPeName } from "./sign-bundled-pe.mjs";
import { invalidFiles, verifyWindowsFile } from "./windows-sign.mjs";

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "list-onefile-pe.py");
/** 解 onefile 目录表要 PyInstaller，只有 build venv 里有。 */
const BUILD_VENV_PYTHON = path.join("python", "build_venv", "Scripts", "python.exe");
const HOOKS_NSI = path.join("src-tauri", "windows", "hooks.nsi");
const TAURI_CONF = path.join("src-tauri", "tauri.conf.json");
const LIST_TIMEOUT_MS = 5 * 60 * 1000;
/** PyInstaller CArchive 的 cookie 魔数，写在归档末尾；签名表追加在它后面，所以只读文件尾部。 */
const ONEFILE_MAGIC = Buffer.from("MEI\x0c\x0b\x0a\x0b\x0e", "latin1");
const ONEFILE_TAIL_BYTES = 1024 * 1024;
const LEGACY_HOOKS = Object.freeze(["NSIS_HOOK_PREINSTALL", "NSIS_HOOK_PREUNINSTALL"]);
/** 0.3.6 以前是宿主 crate 的自动 bin，被 bundler 装进安装根；覆盖安装不会删它们。 */
export const LEGACY_BINARIES = Object.freeze(["codegen_commands.exe", "codegen_ipc_constants.exe"]);

/** 文件尾部有 PyInstaller cookie 就是 onefile。 */
export function isPyInstallerOnefile(file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, ONEFILE_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.includes(ONEFILE_MAGIC);
  } finally {
    fs.closeSync(fd);
  }
}

/** 清单里验签不是 Valid 的条目；entries 为 `{ name, path }`，verify 同 verifyWindowsFile。 */
export function unsignedEntries(entries, verify = verifyWindowsFile) {
  const bad = new Set(invalidFiles([...new Set(entries.map((e) => e.path))], verify));
  return entries.filter((entry) => bad.has(entry.path));
}

export function installedPeEntries(installed) {
  return installed
    .filter((file) => isPeName(file.dest))
    .map((file) => ({ name: file.dest, path: file.source }));
}

function hookBody(hooksText, macro) {
  const start = hooksText.indexOf(`!macro ${macro}`);
  if (start < 0) return "";
  const end = hooksText.indexOf("!macroend", start);
  return hooksText.slice(start, end < 0 ? undefined : end);
}

/** (c)：清单里出现残留名，或 PREINSTALL / PREUNINSTALL（直接或经宏）没按精确名删它们，都算问题。 */
export function legacyBinaryIssues(installed, hooksText) {
  const issues = [];
  const shipped = installed.filter((file) =>
    LEGACY_BINARIES.includes(path.win32.basename(file.dest).toLowerCase()),
  );
  if (shipped.length > 0) {
    issues.push(`安装包带了不该有的 codegen 辅助程序：${shipped.map((f) => f.dest).join(", ")}`);
  }
  for (const hook of LEGACY_HOOKS) {
    const own = hookBody(hooksText, hook);
    const nested = [...own.matchAll(/!insertmacro\s+(\w+)/g)].map((m) => hookBody(hooksText, m[1]));
    const bodies = [own, ...nested];
    for (const name of LEGACY_BINARIES) {
      const line = `Delete "$INSTDIR\\${name}"`;
      if (!bodies.some((body) => body.includes(line))) {
        issues.push(`hooks.nsi 的 ${hook} 没有清掉旧版残留：缺 ${line}`);
      }
    }
  }
  return issues;
}

/** (b)：用 build venv 的 python 解 onefile，返回 `{ entries }` 或 `{ error }`。 */
export function listOnefilePe(exe, { python, outDir, spawn = spawnSync }) {
  const res = spawn(python, [HELPER, exe, outDir], {
    encoding: "utf-8",
    timeout: LIST_TIMEOUT_MS,
    windowsHide: true,
  });
  if (res.error || res.status !== 0) {
    const detail = res.error ? res.error.message : `exit=${res.status} ${res.stderr ?? ""}`;
    return { error: detail.trim() };
  }
  const last =
    String(res.stdout ?? "")
      .trim()
      .split(/\r?\n/)
      .pop() ?? "";
  try {
    const entries = JSON.parse(last);
    if (Array.isArray(entries)) return { entries };
  } catch {
    /* 落到下面的统一报错 */
  }
  return { error: `辅助脚本输出无法解析：${last.slice(0, 200)}` };
}

function unsignedIssue(label, names) {
  return `${label}有 ${names.length} 个 PE 没有有效签名：\n    ${names.join("\n    ")}`;
}

/** 没出 NSIS 时退到 tauri.conf.json 的 externalBin（bundler 产物里同名的那份）。 */
function externalBinEntries({ desktopRoot, triple, readText }) {
  const conf = JSON.parse(readText(path.join(desktopRoot, TAURI_CONF)));
  return (conf.bundle?.externalBin ?? []).map((bin) => ({
    name: `${path.basename(bin)}.exe`,
    path: path.join(desktopRoot, "src-tauri", `${bin}-${triple}.exe`),
  }));
}

function checkOnefiles(
  candidates,
  { desktopRoot, verify, spawn, exists, isOnefile },
  issues,
  notes,
) {
  const onefiles = candidates.filter(
    (entry) => /\.exe$/i.test(entry.name) && exists(entry.path) && isOnefile(entry.path),
  );
  if (onefiles.length === 0) {
    issues.push("安装产物里没认出任何 PyInstaller onefile（sidecar 应该是），内层签名没法验");
    return;
  }
  const python = path.join(desktopRoot, BUILD_VENV_PYTHON);
  if (!exists(python)) {
    issues.push(`解 onefile 要 build venv 的 python，缺：${python}（先跑 python build.py）`);
    return;
  }
  for (const onefile of onefiles) {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-onefile-pe-"));
    try {
      const listed = listOnefilePe(onefile.path, { python, outDir, spawn });
      if (listed.error) {
        issues.push(`${onefile.name} 目录表读不出来：${listed.error}`);
        continue;
      }
      const bad = unsignedEntries(listed.entries, verify);
      const label = `${onefile.name} 内层`;
      if (bad.length > 0)
        issues.push(
          unsignedIssue(
            label,
            bad.map((e) => e.name),
          ),
        );
      else notes.push(`${label} ${listed.entries.length} 个 PE 签名全部有效`);
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }
}

/**
 * check-bundle.mjs 的唯一入口。返回 `{ issues, notes }`，由调用方 fail / info。
 * verify / spawn / readText / exists / isOnefile 可注入，便于测试。
 */
export function checkBundlePe({
  releaseDir,
  desktopRoot,
  triple,
  nsis,
  signed,
  verify = verifyWindowsFile,
  spawn = spawnSync,
  readText = (file) => fs.readFileSync(file, "utf-8"),
  exists = fs.existsSync,
  isOnefile = isPyInstallerOnefile,
}) {
  const issues = [];
  const notes = [];
  let installed = null;
  if (nsis) {
    const nsiPath = renderedNsiPath(releaseDir);
    try {
      installed = parseInstalledFiles(readText(nsiPath));
    } catch (e) {
      issues.push(`读不出安装清单 ${nsiPath}：${e instanceof Error ? e.message : String(e)}`);
    }
    if (installed) {
      issues.push(...legacyBinaryIssues(installed, readText(path.join(desktopRoot, HOOKS_NSI))));
    }
  } else {
    notes.push("未出 NSIS 包，跳过安装清单的 PE 签名与残留检查；onefile 内层按 externalBin 验");
  }
  if (!signed) {
    notes.push("跳过包内 PE 签名检查（STABLEDGE_RELEASE_SIGNED != 1）");
    return { issues, notes };
  }
  if (installed) {
    const pe = installedPeEntries(installed);
    const bad = unsignedEntries(pe, verify);
    if (bad.length > 0)
      issues.push(
        unsignedIssue(
          "安装清单里",
          bad.map((e) => e.name),
        ),
      );
    else notes.push(`安装清单里 ${pe.length} 个 PE 签名全部有效`);
  }
  if (nsis && !installed) return { issues, notes };
  const candidates = installed
    ? installedPeEntries(installed)
    : externalBinEntries({ desktopRoot, triple, readText });
  checkOnefiles(candidates, { desktopRoot, verify, spawn, exists, isOnefile }, issues, notes);
  return { issues, notes };
}
