/**
 * 「读完后再核对」登记表。
 *
 * 宿主写盘不是原子的：Agent 写到一半时用户打开文件，读到的可能是半截内容。自动重载
 * 遇到还在加载中的标签不能直接重读（会与首次读取并发），就在这里记一笔；首次读取
 * 完成后再 stat 一次，修改时间或大小变了就重读。
 */
const pending = new Set<string>();

/** 标签正在加载：登记为读完后补核对一次。 */
export function requestRecheckAfterLoad(path: string): void {
  pending.add(path);
}

/** 取走登记（返回是否需要补核对）。 */
export function takeRecheckAfterLoad(path: string): boolean {
  return pending.delete(path);
}

/** 仅测试用。 */
export function resetLoadRecheckForTest(): void {
  pending.clear();
}
