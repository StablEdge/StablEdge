import { invokeCmd, CommandError } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { isLinuxHost } from "../../../platform/hostPlatform";
import { hostTextKey } from "../../../platform/linuxTextKeys";
import { logger } from "../../../platform/log";

/** 取路径最后一段（兼容 Windows `\` 与 POSIX `/`）。 */
export function baseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

/** 取父目录路径（去掉最后一段）；无父级时回退原路径。 */
export function parentDir(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx > 0 ? trimmed.slice(0, idx) : trimmed;
}

/** 用目录自身的分隔符拼接子名，避免混用 `/` 与 `\`。 */
export function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${sep}${name}`;
}

/**
 * `ancestor` 是否为 `target` 的严格祖先目录（兼容 `\` 与 `/`，相等不算）。
 * 用于文件树按定位目标判断哪些目录节点需要自动展开。
 */
export function isAncestorPath(ancestor: string, target: string): boolean {
  const a = ancestor.replace(/[\\/]+$/, "");
  if (!a || a === target || !target.startsWith(a)) return false;
  const next = target.charAt(a.length);
  return next === "/" || next === "\\";
}

/**
 * 定位信号里与 `path` 这个节点有关的部分：节点就是目标、或是目标的祖先目录时原样返回，
 * 否则 null。文件树节点用它订阅定位信号：打开文件时只有目录链上的节点重渲，
 * 不必整棵树跟着重渲（大仓库里一次全树重渲要好几秒）。
 */
export function revealTargetFor<T extends { path: string }>(
  target: T | null,
  path: string,
): T | null {
  if (!target) return null;
  return target.path === path || isAncestorPath(path, target.path) ? target : null;
}

/** 计算 `path` 相对 `root` 的相对地址；不在 root 下则原样返回。 */
export function relativePath(root: string, path: string): string {
  const r = root.replace(/[\\/]+$/, "");
  if (path === r) return baseName(path);
  if (path.startsWith(r)) {
    return path.slice(r.length).replace(/^[\\/]+/, "");
  }
  return path;
}

/** 把文本写入系统剪贴板（webview 原生 API）。 */
export async function copyTextToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    logger.error(`写入剪贴板失败: ${String(e)}`);
  }
}

function errMsg(e: unknown): string {
  return CommandError.is(e) ? e.message : String(e);
}

export async function openPath(path: string): Promise<void> {
  try {
    await invokeCmd(CMD.FS_OPEN_PATH, { path });
  } catch (e) {
    logger.error(`打开失败 (${path}): ${errMsg(e)}`);
  }
}

export async function revealPath(path: string): Promise<void> {
  try {
    await invokeCmd(CMD.FS_REVEAL_IN_EXPLORER, { path });
  } catch (e) {
    logger.error(`定位失败 (${path}): ${errMsg(e)}`);
  }
}

/** 文件树右键「在文件管理器中显示」的文案键（`workspace`）：Linux 上不说「资源管理器」。 */
export function revealMenuLabelKey(): string {
  return hostTextKey("files.menu.reveal");
}

/** 复制源路径到目标目录（自动去重），返回最终路径；失败返回 null。 */
export async function copyInto(src: string, destDir: string): Promise<string | null> {
  try {
    return await invokeCmd(CMD.FS_COPY_PATH, { src, destDir });
  } catch (e) {
    logger.error(`复制失败 (${src} → ${destDir}): ${errMsg(e)}`);
    return null;
  }
}

/**
 * 本机能不能把文件放进系统剪贴板；不能时菜单里不显示「复制文件」这类项。
 * 宿主的 `fs_copy_to_clipboard` 目前只在 Windows 上实现，Linux 图形版调用只会报错。
 */
export function supportsSystemFileClipboard(): boolean {
  return !isLinuxHost();
}

/** 把文件 / 目录写入系统剪贴板，供资源管理器等外部应用粘贴。 */
export async function copyPathToSystemClipboard(path: string): Promise<boolean> {
  try {
    await invokeCmd(CMD.FS_COPY_TO_CLIPBOARD, { path });
    return true;
  } catch (e) {
    logger.error(`复制到系统剪贴板失败 (${path}): ${errMsg(e)}`);
    return false;
  }
}

/** 在目录下新建空文件；返回是否成功。 */
export async function createFile(dir: string, name: string): Promise<boolean> {
  try {
    await invokeCmd(CMD.FS_CREATE_FILE, { path: joinPath(dir, name) });
    return true;
  } catch (e) {
    logger.error(`新建文件失败 (${name}): ${errMsg(e)}`);
    return false;
  }
}

export async function createDir(dir: string, name: string): Promise<boolean> {
  try {
    await invokeCmd(CMD.FS_CREATE_DIR, { path: joinPath(dir, name) });
    return true;
  } catch (e) {
    logger.error(`新建文件夹失败 (${name}): ${errMsg(e)}`);
    return false;
  }
}

/** 在同目录内重命名；返回是否成功。 */
export async function renameEntry(path: string, newName: string): Promise<boolean> {
  try {
    await invokeCmd(CMD.FS_RENAME, { from: path, to: joinPath(parentDir(path), newName) });
    return true;
  } catch (e) {
    logger.error(`重命名失败 (${path}): ${errMsg(e)}`);
    return false;
  }
}

/**
 * 把 `src` 移动到目标目录 `destDir`（复用 `fs_rename` 的跨目录 move 语义）。
 * 目标已存在同名条目时后端报错、不覆盖，此处仅记日志并返回 false，由调用方
 * 据成功与否决定刷新哪些目录。返回是否成功。
 */
export async function moveEntry(src: string, destDir: string): Promise<boolean> {
  try {
    await invokeCmd(CMD.FS_RENAME, { from: src, to: joinPath(destDir, baseName(src)) });
    return true;
  } catch (e) {
    logger.error(`移动失败 (${src} → ${destDir}): ${errMsg(e)}`);
    return false;
  }
}

export async function deleteEntry(path: string): Promise<boolean> {
  try {
    await invokeCmd(CMD.FS_DELETE, { path });
    return true;
  } catch (e) {
    logger.error(`删除失败 (${path}): ${errMsg(e)}`);
    return false;
  }
}
