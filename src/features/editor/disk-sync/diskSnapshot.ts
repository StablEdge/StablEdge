/**
 * 一组文件的修改时间快照：判断「页面 + 依赖」自上次看过之后有没有变。
 */
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { diskPathKey } from "./diskPathKey";
import { DISK_SNAPSHOT_MISSING } from "./constants";

/** 归一化路径键 → 修改时间（平台不提供时为 null；文件不存在为 {@link DISK_SNAPSHOT_MISSING}）。 */
export type DiskSnapshot = Map<string, number | null>;

async function statModified(path: string): Promise<number | null> {
  try {
    const meta = await invokeCmd(CMD.FS_STAT, { path });
    return meta.modified_ms ?? null;
  } catch {
    return DISK_SNAPSHOT_MISSING;
  }
}

/** 逐个 stat，得到快照。 */
export async function takeDiskSnapshot(paths: readonly string[]): Promise<DiskSnapshot> {
  const entries = await Promise.all(
    paths.map(async (path) => [diskPathKey(path), await statModified(path)] as const),
  );
  return new Map(entries);
}

/**
 * 两次快照之间是否有变化：文件集合变了、任一修改时间变了，或拿不到修改时间（无法判断时
 * 宁可多刷新一次也不漏掉改动）。
 */
export function diskSnapshotChanged(previous: DiskSnapshot, next: DiskSnapshot): boolean {
  if (previous.size !== next.size) return true;
  for (const [key, modified] of next) {
    if (modified === null || !previous.has(key) || previous.get(key) !== modified) return true;
  }
  return false;
}

/** 改动路径里是否有命中 `watched` 的。 */
export function touchesAny(changedPaths: readonly string[], watched: readonly string[]): boolean {
  const keys = new Set(watched.map(diskPathKey));
  return changedPaths.some((path) => keys.has(diskPathKey(path)));
}
