/**
 * 把 tauri 配置的 `bundle.resources` 解析成「源文件 → 包内路径」，供发版检查使用。
 *
 * 规则照 tauri-utils `resources.rs`（2.8 / 2.10 一致）：
 *   - 键里含 `*` 按 glob 展开；映射写法时每个命中文件放到 `值/文件名`（不保留目录层级）；
 *   - 键是目录时递归遍历；映射写法时保留目录内的相对层级，放到 `值/相对路径`；
 *   - 键是文件时，映射写法的包内路径就是值本身；
 *   - 数组写法的包内路径是相对 src-tauri 的路径，`..` 改写成 `_up_`。
 * 路径一律相对 src-tauri 解析（tauri CLI 在该目录下解析）。源路径不存在时返回空数组，
 * 缺文件由 tauri 构建自己报错，这里只关心「会打进去什么」。
 */

import fs from "node:fs";
import path from "node:path";

/** tauri 判定 glob 的依据：键里含 `*`。 */
export const GLOB_MARKER = "*";
const GLOB_SEGMENT_RE = /[*?[]/;
/** tauri `resource_relpath` 把 `..` 改写成 `_up_`（数组写法时的包内路径）。 */
const PARENT_SEGMENT = "..";
const UP_SEGMENT = "_up_";
/** tauri 主配置与 tauri.*.conf.json 覆盖文件的文件名形态（*.example 不匹配）。 */
const TAURI_CONFIG_NAME_RE = /^tauri(\.[^.]+)*\.conf\.json$/;

/** 本机路径转正斜杠。 */
export const toPosix = (p) => p.split(path.sep).join("/");

/** 规范化成正斜杠并去掉末尾斜杠。 */
export const trimSlashes = (p) => path.posix.normalize(p.replace(/\\/g, "/")).replace(/\/+$/, "");

/** 递归列出目录下的全部文件（不含目录本身）。 */
function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const file of walkFiles(full)) out.push(file);
    } else {
      out.push(full);
    }
  }
  return out;
}

/** glob 片段转正则：`**` 可跨目录，`*` / `?` 不跨 `/`。 */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      re += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (ch === "*") {
      re += "[^/]*";
    } else if (ch === "?") {
      re += "[^/]";
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

/** 数组写法的包内路径：相对 src-tauri 的路径，`..` 换成 `_up_`。 */
function tauriRelpath(tauriDir, file) {
  return toPosix(path.relative(tauriDir, file))
    .split("/")
    .map((seg) => (seg === PARENT_SEGMENT ? UP_SEGMENT : seg))
    .join("/");
}

/**
 * 读一份 tauri 配置对象的 resources。数组写法 target 为 null；
 * 映射写法里值为 null 的（JSON merge patch 的删除）跳过。
 * @param {unknown} config
 * @returns {{ source: string; target: string | null }[]}
 */
export function readResourceEntries(config) {
  const resources = config?.bundle?.resources;
  if (Array.isArray(resources)) {
    return resources
      .filter((s) => typeof s === "string")
      .map((source) => ({ source, target: null }));
  }
  if (resources === null || typeof resources !== "object") return [];
  return Object.entries(resources)
    .filter(([, target]) => typeof target === "string")
    .map(([source, target]) => ({ source, target }));
}

/**
 * 按 tauri 的规则把一条 resources 解析成实际文件；源路径不存在返回空数组。
 * @param {{ source: string; target: string | null }} entry
 * @param {string} tauriDir src-tauri 绝对路径
 * @returns {{ source: string; target: string }[]}
 */
export function resolveResourceEntry({ source, target }, tauriDir) {
  const mapTarget = (file, mapped) => (target === null ? tauriRelpath(tauriDir, file) : mapped);
  if (source.includes(GLOB_MARKER)) {
    const segments = source.split(/[\\/]/);
    const firstGlob = segments.findIndex((seg) => GLOB_SEGMENT_RE.test(seg));
    const base = path.resolve(tauriDir, ...segments.slice(0, firstGlob));
    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) return [];
    const re = globToRegExp(segments.slice(firstGlob).join("/"));
    return walkFiles(base)
      .filter((file) => re.test(toPosix(path.relative(base, file))))
      .map((file) => ({
        source: file,
        target: mapTarget(file, path.posix.join(target ?? "", path.basename(file))),
      }));
  }
  const abs = path.resolve(tauriDir, source);
  if (!fs.existsSync(abs)) return [];
  if (!fs.statSync(abs).isDirectory()) {
    return [{ source: abs, target: mapTarget(abs, trimSlashes(target ?? "")) }];
  }
  return walkFiles(abs).map((file) => ({
    source: file,
    target: mapTarget(file, path.posix.join(target ?? "", toPosix(path.relative(abs, file)))),
  }));
}

/**
 * 列出目录下的 tauri 主配置与 tauri.*.conf.json（按目录顺序，目录内按文件名排序）。
 * @param {string[]} configDirs
 * @returns {string[]}
 */
export function findTauriConfigs(configDirs) {
  return configDirs
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) =>
      fs
        .readdirSync(dir)
        .filter((name) => TAURI_CONFIG_NAME_RE.test(name))
        .sort()
        .map((name) => path.join(dir, name)),
    );
}
