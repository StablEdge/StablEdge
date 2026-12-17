/**
 * 比较本地路径用的归一化键：解析成工作区绝对路径、统一正斜杠、去尾部斜杠、忽略大小写。
 * 磁盘同步里「改动路径是否命中某个页面 / 依赖」都按这个键比较。
 */
import { resolveWorkspacePath } from "../../../stores/workspacePath";

const BACKSLASH_RE = /\\/g;
const TRAILING_SLASH_RE = /\/+$/;

export function diskPathKey(path: string): string {
  return resolveWorkspacePath(path)
    .replace(BACKSLASH_RE, "/")
    .replace(TRAILING_SLASH_RE, "")
    .toLowerCase();
}

/** 已打开文件是否受这批改动影响的判定函数。 */
export type DiskPathMatcher = (path: string) => boolean;

/**
 * 改动路径列表 → 判定函数：文件本身或它的任一上级目录在列表里即算命中（目录改名 / 删除
 * 会连带下面的文件）。`paths` 为 null / undefined 表示改动路径未知，返回 null（全量核对）。
 */
export function diskPathMatcher(
  paths: readonly string[] | null | undefined,
): DiskPathMatcher | null {
  if (paths == null) return null;
  const keys = new Set(paths.map(diskPathKey));
  return (path) => {
    let key = diskPathKey(path);
    while (key) {
      if (keys.has(key)) return true;
      const cut = key.lastIndexOf("/");
      key = cut > 0 ? key.slice(0, cut) : "";
    }
    return false;
  };
}
