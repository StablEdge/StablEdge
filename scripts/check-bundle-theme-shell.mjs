/**
 * 主题包 `.sdt` 资源管理器扩展（src-tauri/theme-shell，产物 stabledge_theme_shell.dll）的出包检查，
 * 拆成可单测的纯函数，由 check-bundle.mjs 决定 fail / info；release.mjs 从这里取产物名与资源登记。
 *   pre（Windows）：src-tauri/binaries 下的 DLL 存在、不低于体积下限、是 x86_64 PE、文件版本以
 *     package.json 版本开头，SIGNED=1 时验签；.sdt 图标 icons/sdt.ico 存在且是 ICO；
 *     三处写死的标识一致（见 consistencyIssues）。
 *   post（Windows + NSIS）：安装清单里有 DLL 和图标，都装在安装根（hooks.nsi 按 $INSTDIR\<名> 注册）。
 * 包内 PE 签名由 check-bundle-pe.mjs 按安装清单统一验，这里不重复。
 */
import fs from "node:fs";
import path from "node:path";

export const THEME_SHELL_DLL = "stabledge_theme_shell.dll";
export const THEME_ICON = "sdt.ico";
/** 相对仓库根。 */
export const THEME_SHELL_MANIFEST = path.join("src-tauri", "theme-shell", "Cargo.toml");
export const THEME_SHELL_BINARY = path.join("src-tauri", "binaries", THEME_SHELL_DLL);
export const THEME_ICON_SOURCE = path.join("src-tauri", "icons", THEME_ICON);
/** 互相比对的源文件（相对仓库根）。 */
export const SOURCES = Object.freeze({
  hooks: path.join("src-tauri", "windows", "hooks.nsi"),
  constants: path.join("src-tauri", "theme-shell", "src", "constants.rs"),
  manifest: THEME_SHELL_MANIFEST,
  leftover: path.join("src-tauri", "src", "theme", "shell_leftover.rs"),
  tauriConf: path.join("src-tauri", "tauri.conf.json"),
});
/** 链接了 windows / png 的 cdylib 远大于这个值；低于它说明产物是空壳或编错了目标。 */
export const THEME_SHELL_MIN_BYTES = 64 * 1024;
export const PE_MACHINE_X64 = 0x8664;
const PE_MAGIC = Buffer.from([0x4d, 0x5a]);
/** ICO 文件头：reserved = 0、type = 1（图标）。 */
const ICO_MAGIC = Buffer.from([0x00, 0x00, 0x01, 0x00]);
const THEME_EXT = "sdt";
const DEFINE_LINE = /^!define\s+(\w+)\s+"([^"]*)"/gm;
const RUST_GUID = /pub const (\w+): GUID = GUID::from_u128\(0x([0-9a-f_]+)\);/gi;
const RUST_STR_ARRAY = /pub const RETIRED_DLL_NAMES: \[&str; \d+\] = \[([^\]]*)\];/;
const QUOTED = /"([^"]*)"/g;
const TOML_PACKAGE_VERSION = /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m;
const TOML_LIB_NAME = /^\[lib\][^[]*?^name\s*=\s*"([^"]+)"/m;
const GUID_GROUPS = [8, 4, 4, 4, 12];
/** hooks.nsi 的 define 名 → theme-shell constants.rs 的常量名。 */
export const CLSID_PAIRS = Object.freeze({
  STABLEDGE_THEME_SHELL_THUMB_CLSID: "CLSID_THUMBNAIL",
  STABLEDGE_THEME_SHELL_INFOTIP_CLSID: "CLSID_INFOTIP",
});
const HOOK_DLL = "STABLEDGE_THEME_SHELL_DLL";
const HOOK_RETIRED = ["STABLEDGE_THEME_SHELL_DLL_OLD", "STABLEDGE_THEME_SHELL_DLL_OLD2"];
const HOOK_PROGID = "STABLEDGE_THEME_PROGID";
const HOOK_ICON = "STABLEDGE_THEME_ICON";

/**
 * release.mjs 合进 `--config` 覆盖的 Windows 资源：仓库里 src-tauri 相对路径 → 安装根下的文件名。
 * 只在 release 出包时登记（与 wfp-helper 一样不写进 tauri.conf.json），dev 与内部版构建不要求有 DLL。
 */
export function themeShellResources() {
  return {
    [`binaries/${THEME_SHELL_DLL}`]: THEME_SHELL_DLL,
    [`icons/${THEME_ICON}`]: THEME_ICON,
  };
}

/** `!define NAME "value"` → { NAME: value }。 */
export function readHookDefines(text) {
  return Object.fromEntries([...text.matchAll(DEFINE_LINE)].map((m) => [m[1], m[2]]));
}

/** `GUID::from_u128(0x799dd6f3_0f7f_...)` → `{799DD6F3-0F7F-...}`，按常量名取。 */
export function readRustClsids(text) {
  const entries = [...text.matchAll(RUST_GUID)].map((m) => [m[1], formatGuid(m[2])]);
  return Object.fromEntries(entries);
}

function formatGuid(hex) {
  const digits = hex.replaceAll("_", "").toUpperCase();
  const groups = [];
  let offset = 0;
  for (const width of GUID_GROUPS) {
    groups.push(digits.slice(offset, offset + width));
    offset += width;
  }
  return `{${groups.join("-")}}`;
}

export function readRetiredNames(text) {
  const body = RUST_STR_ARRAY.exec(text)?.[1] ?? "";
  return [...body.matchAll(QUOTED)].map((m) => m[1]);
}

/** tauri.conf.json 里扩展名含 sdt 的文件关联名：Tauri 模板拿它当 ProgID。 */
export function sdtAssociationName(tauriConf) {
  const associations = tauriConf.bundle?.fileAssociations ?? [];
  return associations.find((item) => (item.ext ?? []).includes(THEME_EXT))?.name ?? null;
}

/**
 * 几处各自写死的标识必须一致，否则注册表指向的类、清理的文件名对不上：
 * CLSID（hooks.nsi ↔ constants.rs）、DLL 名（hooks.nsi ↔ Cargo.toml [lib] name）、
 * 旧 DLL 名（hooks.nsi ↔ 宿主 shell_leftover.rs）、ProgID（hooks.nsi ↔ tauri.conf.json 的关联名）、
 * 图标名与 crate 版本（↔ package.json）。texts 的键同 SOURCES，另加 version。
 */
export function consistencyIssues({ hooks, constants, manifest, leftover, tauriConf, version }) {
  const issues = [];
  const defines = readHookDefines(hooks);
  const rust = readRustClsids(constants);
  for (const [define, constant] of Object.entries(CLSID_PAIRS)) {
    if (!defines[define] || defines[define] !== rust[constant]) {
      issues.push(
        `CLSID 不一致：hooks.nsi ${define}=${defines[define]}，constants.rs ${constant}=${rust[constant]}`,
      );
    }
  }
  const libName = TOML_LIB_NAME.exec(manifest)?.[1];
  if (defines[HOOK_DLL] !== THEME_SHELL_DLL || `${libName}.dll` !== THEME_SHELL_DLL) {
    issues.push(
      `DLL 名不一致：hooks.nsi=${defines[HOOK_DLL]}，[lib] name=${libName}，期望 ${THEME_SHELL_DLL}`,
    );
  }
  const hookRetired = HOOK_RETIRED.map((name) => defines[name]);
  if (hookRetired.join("|") !== readRetiredNames(leftover).join("|")) {
    issues.push(
      `旧 DLL 名不一致：hooks.nsi=${hookRetired.join(",")}，shell_leftover.rs=${readRetiredNames(leftover).join(",")}`,
    );
  }
  const progId = sdtAssociationName(JSON.parse(tauriConf));
  if (!progId || defines[HOOK_PROGID] !== progId) {
    issues.push(
      `ProgID 不一致：hooks.nsi=${defines[HOOK_PROGID]}，tauri.conf.json .sdt 关联名=${progId}`,
    );
  }
  if (defines[HOOK_ICON] !== THEME_ICON) {
    issues.push(`图标名不一致：hooks.nsi=${defines[HOOK_ICON]}，期望 ${THEME_ICON}`);
  }
  const crateVersion = TOML_PACKAGE_VERSION.exec(manifest)?.[1];
  if (crateVersion !== version) {
    issues.push(`theme-shell 版本 ${crateVersion} 与 package.json ${version} 不一致`);
  }
  return issues;
}

/** 按 SOURCES 读出 consistencyIssues 要的文本。 */
export function readSources(desktopRoot, readText = (file) => fs.readFileSync(file, "utf-8")) {
  return Object.fromEntries(
    Object.entries(SOURCES).map(([key, rel]) => [key, readText(path.join(desktopRoot, rel))]),
  );
}

/**
 * pre 阶段的产物检查。deps：sizeOf(abs) → 字节数或 null；readHead(abs, n) → Buffer；
 * peMachine(abs) → 机器类型或 null；fileVersion(abs) → 版本串。返回 `{ issues, notes, dll }`，
 * dll 是 DLL 绝对路径，产物合格时调用方再按 SIGNED 验签。
 */
export function checkThemeShellPre({ desktopRoot, version }, deps) {
  const issues = [];
  const notes = [];
  const dll = path.join(desktopRoot, THEME_SHELL_BINARY);
  const size = deps.sizeOf(dll);
  let dllOk = false;
  if (size === null || size < THEME_SHELL_MIN_BYTES) {
    issues.push(`主题扩展 DLL 缺失或体积异常：${THEME_SHELL_BINARY}（${size ?? "missing"} bytes）`);
  } else if (!deps.readHead(dll, PE_MAGIC.length).equals(PE_MAGIC)) {
    issues.push(`主题扩展 DLL 不是合法 PE：${THEME_SHELL_BINARY}`);
  } else {
    dllOk = true;
    notes.push(`pre · 主题扩展 DLL OK · ${THEME_SHELL_BINARY} (${size} bytes)`);
    if (deps.peMachine(dll) !== PE_MACHINE_X64) {
      issues.push(`主题扩展 DLL 架构不是 x86_64：${THEME_SHELL_BINARY}`);
    }
    const fileVersion = deps.fileVersion(dll);
    if (!fileVersion.startsWith(version)) {
      issues.push(`主题扩展 DLL 版本不匹配：${fileVersion || "<missing>"}，期望 ${version}`);
    }
  }
  const icon = path.join(desktopRoot, THEME_ICON_SOURCE);
  const iconSize = deps.sizeOf(icon);
  if (iconSize === null || iconSize < ICO_MAGIC.length) {
    issues.push(`.sdt 图标缺失：${THEME_ICON_SOURCE}（用 node scripts/gen-sdt-icon.mjs 生成）`);
  } else if (!deps.readHead(icon, ICO_MAGIC.length).equals(ICO_MAGIC)) {
    issues.push(`.sdt 图标不是 ICO：${THEME_ICON_SOURCE}`);
  } else {
    notes.push(`pre · .sdt 图标 OK · ${THEME_ICON_SOURCE} (${iconSize} bytes)`);
  }
  return { issues, notes, dll: dllOk ? dll : null };
}

/** post：安装清单（parseInstalledFiles 的结果）里 DLL 和图标都在安装根。 */
export function installedIssues(files) {
  const dests = new Set(files.map((file) => file.dest.toLowerCase()));
  return [THEME_SHELL_DLL, THEME_ICON]
    .filter((name) => !dests.has(name))
    .map((name) => `NSIS 安装清单没有把 ${name} 装进安装根（release.mjs 的资源登记缺了）`);
}
