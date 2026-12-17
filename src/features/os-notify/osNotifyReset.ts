/**
 * 新增提醒各来源的内存状态（基线、合并组件数、已弹的 tag）在登出时一起清掉：各来源在模块加载时
 * 登记自己的清理函数，`resetUserStores` 只调这一个入口，不用逐个认识来源。
 */
const resets = new Set<() => void>();

export function registerOsNotifyReset(reset: () => void): void {
  resets.add(reset);
}

export function resetOsNotifySources(): void {
  for (const reset of resets) reset();
}
