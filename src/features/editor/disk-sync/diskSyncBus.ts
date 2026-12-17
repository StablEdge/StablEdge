/**
 * 磁盘同步的无依赖转发层。
 *
 * 真正干活的 `notifyDiskChanged`（`diskSync.ts`）要读编辑器 store；编辑器 store 自己的
 * 保存动作若直接 import 它会形成循环依赖，所以 store 内部只依赖这里，由 `diskSync.ts`
 * 在模块加载时把执行者挂上。没挂上时（单测、启动早期）静默跳过。
 */
import type { DiskSyncSource } from "./constants";

/** 执行一次同步；`paths` 为 null 表示改动路径未知（全量按 stat 核对）。 */
export type DiskSyncHandler = (
  paths: readonly string[] | null,
  source: DiskSyncSource,
) => Promise<void>;

let handler: DiskSyncHandler | null = null;

/** 挂上（或在单测里替换 / 清空）执行者。 */
export function setDiskSyncHandler(next: DiskSyncHandler | null): void {
  handler = next;
}

/** 转发给 `notifyDiskChanged`；执行者未挂上时什么也不做。 */
export function requestDiskSync(
  paths: readonly string[] | null,
  source: DiskSyncSource,
): Promise<void> {
  return handler ? handler(paths, source) : Promise.resolve();
}
